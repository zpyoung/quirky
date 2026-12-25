import { queueClaimKey } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { IterationPhase, NeedsYouReason } from '../../shared/fork-loops/loop-types'
import {
  awaitLaunchedAgent,
  errorMessage,
  nextIterationSlot,
  observeUntilSettled,
  relaunchLoopAgent,
  resolvePane
} from './loop-agent-session'
import type { QueueItem } from './loop-database'
import { readHistory } from './loop-decision-input'
import type { IterationContext } from './loop-driver-types'
import { endIteration, type IterationEndHost } from './loop-iteration-end'
import {
  LAUNCHED_SESSION,
  LoopIterationHandoff,
  type HandoffHeld,
  type LoopSessionUse
} from './loop-iteration-handoff'
import {
  deliverIterationPrompt,
  unsentOutcome,
  type IterationOutcome
} from './loop-iteration-prompt'
import type { LoopObjectiveRunner } from './loop-objective-runner'
import { claimQueueItem } from './loop-queue-claim'

export type IterationRequest = {
  freshSession: boolean
  source: 'repeat' | { queueItemId: string }
  isRetry: boolean
}

/** What running an iteration needs from the driver that decided on it. */
export type IterationRunHost = Omit<IterationEndHost, 'objective' | 'signal'> & {
  loopId: string
  objective: Pick<
    LoopObjectiveRunner,
    'workerStatus' | 'objectiveStatus' | 'iterationSending' | 'iterationRefused' | 'iterationEnded'
  >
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

/**
 * Runs one attempt: claims its work, readies a session, delivers the prompt and ends it. `held`
 * means a handoff could not be made safely, so nothing was sent and the loop must wait for a person.
 */
export async function runIteration(
  host: IterationRunHost,
  { freshSession, source, isRetry }: IterationRequest
): Promise<void | HandoffHeld> {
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
    settlement: IterationOutcome,
    failure?: string,
    paneHandle?: string,
    finished: QueueItem | null = null
  ): Promise<void> =>
    endIteration({ ...host, signal }, { ctx, settlement, failure, paneHandle, item: finished })

  const hold = (held: HandoffHeld): HandoffHeld => {
    store.updateIteration(loopId, n, attempt, {
      endedAt: host.now(),
      endReason: 'stopped',
      error: held.held
    })
    return held
  }

  let pane = resolvePane(deps.runtime, loop.paneKey)
  const handoff = loop.config.handoff
    ? new LoopIterationHandoff(deps, ctx, loop.config.handoff, item, session, host.objective)
    : null
  const prepared = await handoff?.prepare(pane, isRetry)
  if (host.disposed()) {
    return
  }
  if (prepared && 'held' in prepared) {
    return hold(prepared)
  }
  if (!pane || (prepared ? prepared.relaunch : isRetry || (freshSession && session.used))) {
    // a stop that arrives while the handoff is prepared must not open a session
    if (handoff && signal.aborted) {
      return end({ kind: 'aborted' })
    }
    const replaced = loop.paneKey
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
      Object.assign(session, LAUNCHED_SESSION)
      const open = handoff?.launched(launched.paneKey, replaced, launched.closeError)
      if (open) {
        return hold(open)
      }
    } catch (error) {
      return end({ kind: 'crashed', exitCode: null }, errorMessage(error))
    }
  }
  if (session.starting) {
    const ready = await awaitLaunchedAgent({
      pane,
      agent: loop.agent,
      ...paneWatch,
      now: host.now,
      onBlocked: (reason) => host.enterNeedsYou(reason),
      onUnblocked: () => host.leaveNeedsYou('sending')
    })
    if (ready !== 'ready') {
      return end({ kind: ready === 'aborted' ? 'aborted' : 'crashed', exitCode: null })
    }
    session.starting = false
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
    onRefused: () => host.objective.iterationRefused(ctx),
    handoff,
    ...paneWatch,
    onNeedsYou: () => host.enterNeedsYou('interactive-prompt'),
    onResumed: () => host.leaveNeedsYou('sending')
  })
  if (delivery.kind === 'held') {
    return hold({ held: delivery.detail })
  }
  if (delivery.kind !== 'sent') {
    // an unconfirmed prompt may be running, so a fresh-session policy must relaunch on resume
    if (delivery.kind === 'unconfirmed') {
      Object.assign(session, { used: true, untouched: false })
    }
    return end(unsentOutcome(delivery), delivery.kind === 'aborted' ? undefined : delivery.message)
  }
  const { sentAt } = delivery
  Object.assign(session, { used: true, preambleSent: true, untouched: false, settledHere: null })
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
  await end(settlement, undefined, pane.handle, item)
  if (settlement.kind === 'settled') {
    session.settledHere = `${n}.${attempt}`
  }
}
