import { isQueueItemScoped, queueClaimKey } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { IterationPhase, NeedsYouReason } from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import {
  awaitLaunchedAgent,
  errorMessage,
  nextIterationSlot,
  observeUntilSettled,
  relaunchLoopAgent,
  resolvePane
} from './loop-agent-session'
import { readHistory } from './loop-decision-input'
import type { IterationContext } from './loop-driver-types'
import { endIteration, type IterationEndHost } from './loop-iteration-end'
import { deliverIterationPrompt } from './loop-iteration-prompt'
import type { LoopObjectiveRunner } from './loop-objective-runner'
import { claimQueueItem } from './loop-queue-claim'

/** What the agent session in the loop's pane has already been given by this driver. */
export type LoopSessionUse = { used: boolean; preambleSent: boolean }

export type IterationRequest = {
  freshSession: boolean
  source: 'repeat' | { queueItemId: string }
  isRetry: boolean
}

/** What running an iteration needs from the driver that decided on it. */
export type IterationRunHost = Omit<IterationEndHost, 'objective' | 'signal'> & {
  loopId: string
  objective: Pick<LoopObjectiveRunner, 'workerStatus' | 'iterationSending' | 'iterationEnded'>
  session: LoopSessionUse
  /** Settles when no pane is being reopened for the loop. */
  reopened(): Promise<void>
  /** Waits one poll, so a claim that found nothing is not retried in a tight loop. */
  idle(): Promise<void>
  begin(iteration: { n: number; startedAt: number }): AbortSignal
  startHold(): void
  endHold(): void
  enterNeedsYou(reason: NeedsYouReason): void
  leaveNeedsYou(phase: IterationPhase): void
}

/** Runs one attempt: claims its work, readies a session, delivers the prompt and ends it. */
export async function runIteration(
  host: IterationRunHost,
  { freshSession, source, isRetry }: IterationRequest
): Promise<void> {
  const { deps, loopId, session } = host
  const { store } = deps
  let loop = host.row()
  const { n, attempt, reRun } = nextIterationSlot(store, loopId, loop, isRetry)
  // claimed before the first await so a queue edit cannot land between the decision and the claim
  const item = claimQueueItem(store, loopId, source, isRetry || reRun)
  if (loop.config.promptSource.kind === 'queue' && item === null) {
    await host.idle()
    return
  }
  await host.reopened()
  loop = host.row()
  const startedAt = host.now()
  store.insertIteration(loopId, {
    n,
    attempt,
    promptSent: '',
    startedAt,
    queueClaim: item && queueClaimKey(item)
  })
  const signal = host.begin({ n, startedAt })
  const targets = await deps.targets(loop.worktreeId).catch(() => null)
  const ctx: IterationContext = {
    n,
    attempt,
    startedAt,
    loop,
    targets,
    before: null,
    usageBefore: null,
    error: null,
    objectiveStatus: host.objective.workerStatus()
  }
  const paneWatch = {
    runtime: deps.runtime,
    signal,
    pollMs: deps.pollMs,
    sleep: deps.sleep,
    onPhase: (phase: IterationPhase) => host.commit({}, phase),
    onHoldStart: () => host.startHold(),
    onHoldEnd: () => host.endHold()
  }
  const end = (
    settlement: IterationSettlement,
    failure?: string,
    paneHandle?: string
  ): Promise<void> => endIteration({ ...host, signal }, { ctx, settlement, failure, paneHandle })

  let pane = resolvePane(deps.runtime, loop.paneKey)
  if (!pane || isRetry || (freshSession && session.used)) {
    host.commit({}, 'relaunching')
    try {
      const launched = await relaunchLoopAgent(deps.runtime, loop, pane)
      host.commit(
        { tabId: launched.tabId, paneKey: launched.paneKey, ptyId: launched.ptyId },
        'sending'
      )
      pane = { handle: launched.handle, ptyId: launched.ptyId }
      ctx.error = launched.closeError
      loop = host.row()
      ctx.loop = loop
      session.used = false
      session.preambleSent = false
    } catch (error) {
      return end({ kind: 'crashed', exitCode: null }, errorMessage(error))
    }
    const ready = await awaitLaunchedAgent({
      pane,
      ...paneWatch,
      now: host.now,
      onBlocked: (reason) => host.enterNeedsYou(reason),
      onUnblocked: () => host.leaveNeedsYou('sending')
    })
    if (ready !== 'ready') {
      return end({ kind: ready === 'aborted' ? 'aborted' : 'crashed', exitCode: null })
    }
  }

  const freshForUsage = !session.used
  const delivery = await deliverIterationPrompt({
    deps,
    ctx,
    item,
    pane,
    includePreamble: !session.preambleSent,
    history: () => readHistory(deps, loopId),
    stopped: () => host.disposed(),
    onSending: () => host.objective.iterationSending(ctx),
    ...paneWatch
  })
  if (delivery.kind !== 'sent') {
    return end(
      delivery.kind === 'aborted' ? { kind: 'aborted' } : { kind: 'crashed', exitCode: null },
      delivery.kind === 'failed' ? delivery.message : undefined
    )
  }
  const { sentAt } = delivery
  session.used = true
  session.preambleSent = true
  host.commit({}, 'working')

  const settlement = await observeUntilSettled({
    observer: deps.observer,
    pane,
    paneKey: () => host.row().paneKey ?? loop.paneKey ?? '',
    sentAt,
    ...paneWatch,
    onNeedsYou: (reason) => host.enterNeedsYou(reason),
    onResumed: () => host.leaveNeedsYou('working')
  })
  if (host.disposed()) {
    return
  }
  if (freshForUsage && !ctx.usageBefore) {
    ctx.usageBefore = { providerSessionId: '', costUsd: 0, totalTokens: 0 }
  }
  await end(settlement, undefined, pane.handle)
  // an item whose evidence is its own stays in flight until that evidence passes
  if (item && settlement.kind === 'settled' && !isQueueItemScoped(host.row().config)) {
    store.setQueueItemState(loopId, item.id, 'done')
  }
}
