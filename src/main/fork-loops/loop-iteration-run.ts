import { queueClaimKey } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { IterationPhase, NeedsYouReason } from '../../shared/fork-loops/loop-types'
import { isSessionNewSince } from './loop-agent-sessions'
import { nextIterationSlot, resolvePane } from './loop-agent-session'
import type { QueueItem } from './loop-database'
import { readHistory } from './loop-decision-input'
import type { LoopDriverPayment } from './loop-driver-payment'
import type { IterationContext } from './loop-driver-types'
import { endIteration, type IterationEndHost } from './loop-iteration-end'
import {
  LAUNCHED_SESSION,
  LoopIterationHandoff,
  type HandoffHeld,
  type LoopSessionUse
} from './loop-iteration-handoff'
import { openIterationPane } from './loop-iteration-pane'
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
export type IterationRunHost = Omit<IterationEndHost, 'objective' | 'signal' | 'payment'> & {
  loopId: string
  payment: LoopDriverPayment
  /** Whether the driver holds evidence of an earlier attempt since it started. */
  hasLatest(): boolean
  objective: Pick<
    LoopObjectiveRunner,
    | 'workerStatus'
    | 'objectiveStatus'
    | 'lastProgress'
    | 'iterationSending'
    | 'promptNotSent'
    | 'iterationEnded'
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
 * Runs one attempt: holds its budget, claims its work, readies a session, delivers the prompt and
 * ends it. `held` means a handoff could not be made safely, so nothing was sent and the loop must
 * wait for a person.
 */
export async function runIteration(
  host: IterationRunHost,
  { freshSession, source, isRetry }: IterationRequest
): Promise<void | HandoffHeld> {
  const { deps, loopId, payment, session } = host
  const { store } = deps
  let loop = host.row()
  const { n, attempt, reRun } = nextIterationSlot(store, loopId, loop, isRetry)
  if (!payment.reserve(loop, { n, attempt }, isRetry, host.hasLatest())) {
    return
  }
  // claimed before the first await so a queue edit cannot land between the decision and the claim
  const item = claimQueueItem(store, loopId, source, isRetry || reRun)
  if (loop.config.promptSource.kind === 'queue' && item === null) {
    payment.letGo()
    await host.idle()
    return
  }
  await host.reopened()
  if (host.disposed()) {
    return
  }
  loop = host.row()
  const previous = store.listIterations(loopId).at(-1)
  // a change of agent since the crash has already given the work a new session
  const hasCrashed =
    isRetry && (session.used || !previous || !isSessionNewSince(previous, loopId, deps.agents))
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
    objectiveStatus: host.objective.workerStatus(),
    replyRequests: payment.claimsRequest()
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
    store.updateIteration(loopId, n, attempt, { error: held.held })
    if (!payment.abandonIteration()) {
      store.updateIteration(loopId, n, attempt, { endedAt: host.now(), endReason: 'stopped' })
    }
    return held
  }

  const current = resolvePane(deps.runtime, loop.paneKey)
  const handoff = loop.config.handoff
    ? new LoopIterationHandoff(deps, ctx, loop.config.handoff, item, session, host.objective)
    : null
  const prepared = await handoff?.prepare(current, hasCrashed)
  if (host.disposed()) {
    return
  }
  if (prepared && 'held' in prepared) {
    return hold(prepared)
  }
  // the one place that chooses between the same session and a new one
  const mustReplace = prepared ? prepared.relaunch : hasCrashed || (freshSession && session.used)
  // a stop that arrives while the handoff is prepared must not open a session
  if (handoff && signal.aborted && (mustReplace || !current)) {
    return end({ kind: 'aborted' })
  }
  const opened = await openIterationPane({
    ctx,
    agents: deps.agents,
    pane: current,
    mustReplace,
    isStarting: session.starting,
    watch: {
      ...paneWatch,
      timeoutMs: payment.startupTimeMs(),
      now: host.now,
      onBlocked: (reason) => host.enterNeedsYou(reason),
      onUnblocked: () => host.leaveNeedsYou('sending')
    },
    commit: (patch, phase) => host.commit(patch, phase),
    onReplaced: ({ paneKey, replaced, closeError }) => {
      Object.assign(session, LAUNCHED_SESSION)
      payment.paneReplaced()
      return handoff?.launched(paneKey, replaced, closeError) ?? null
    }
  })
  if (opened.kind === 'held') {
    return hold(opened.held)
  }
  if (opened.kind === 'ended') {
    return end(opened.outcome, opened.failure)
  }
  const { pane } = opened
  session.starting = false

  const freshForUsage = !session.used
  const delivery = await deliverIterationPrompt({
    deps,
    ctx,
    item,
    pane,
    includePreamble: !session.preambleSent,
    history: () => readHistory(deps, loopId),
    stopped: () => host.disposed(),
    payment: payment.promptPayment(ctx),
    onSending: () => host.objective.iterationSending(ctx),
    onRefused: () => host.objective.promptNotSent(ctx),
    handoff,
    ...paneWatch,
    onNeedsYou: () => host.enterNeedsYou('interactive-prompt'),
    onResumed: (phase) => host.leaveNeedsYou(phase)
  })
  if (delivery.kind === 'held') {
    return hold({ held: delivery.detail })
  }
  if (delivery.kind === 'refused') {
    return payment.promptRefused(delivery.pause)
  }
  if (delivery.kind !== 'sent') {
    // an unconfirmed prompt may be running, so a fresh-session policy must relaunch on resume
    if (delivery.kind === 'unconfirmed') {
      payment.promptSent()
      Object.assign(session, { used: true, untouched: false })
    }
    return end(unsentOutcome(delivery), delivery.kind === 'aborted' ? undefined : delivery.message)
  }
  payment.promptSent()
  Object.assign(session, { used: true, preambleSent: true, untouched: false, settledHere: null })
  host.commit({}, 'working')

  const settlement = await payment.observe({
    observer: deps.observer,
    pane,
    paneKey: () => host.row().paneKey ?? ctx.loop.paneKey ?? '',
    sentAt: delivery.sentAt,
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
