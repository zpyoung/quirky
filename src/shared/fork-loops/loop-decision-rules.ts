import type { ObjectiveRevision } from './adaptive-objective'
import type { LoopObservation } from './adaptive-observation'
import type { VersionComparison } from './adaptive-version-comparison'
import type { LoopAgentGate } from './loop-agent-gate'
import type { LoopBudgetGate } from './loop-budget-gate'
import type {
  HoldSignals,
  IterationEvidence,
  IterationRecord,
  LoopConfig,
  LoopRuntimeState,
  ParsedMarker,
  PauseReason,
  WaitReason
} from './loop-types'

const MS_PER_MINUTE = 60_000
export const LIMIT_RESET_GRACE_MS = 60_000

export type LoopQueueItemView = {
  id: string
  position: number
  state: 'pending' | 'in-flight' | 'done'
  /** How many times the item was taken from the queue; tells a repeated queue's passes apart. */
  claim?: number
}

/** What an adaptive decision reads besides the loop, its history and the latest iteration. */
export type AdaptiveDecisionContext = {
  objective: ObjectiveRevision
  observations: readonly LoopObservation[]
  /** Identity of the workspace as it is now; null when the host could not establish one. */
  currentInput: string | null
  /** When the loop last started or resumed; only failed measurements since then use up attempts. */
  attemptsSince: number
  /** The last iteration whose protected-path hits a person has seen and resumed past. */
  reviewedHitsThrough: number
  /** Set for a loop with an agent plan. */
  agents?: LoopAgentGate
}

export type ObservationReason = 'baseline' | 'verify' | 'confirm' | 'sample' | 'compare'

export type LoopAction =
  | {
      kind: 'start-iteration'
      freshSession: boolean
      promptSource: 'repeat' | { queueItemId: string }
    }
  | { kind: 'wait'; until: number | 'agent-idle' | 'user-idle'; reason: WaitReason }
  | { kind: 'pause'; reason: PauseReason; detail?: string }
  | { kind: 'complete' }
  | { kind: 'retry-crashed'; freshSession: true }
  /** Adaptive loops only: the host measures without sending the agent anything. */
  | {
      kind: 'observe'
      signals: string[]
      reason: ObservationReason
      /** A pending item to take first, so its baseline is filed under it. */
      claim?: { queueItemId: string }
      /** Set with the reason `compare`. */
      compare?: VersionComparison
    }
  /** Adaptive loops only: the item in flight is proven, so the queue may move on. */
  | { kind: 'finish-item'; queueItemId: string }

export type DecideNextInput = {
  loop: LoopConfig
  state: LoopRuntimeState
  history: IterationRecord[]
  latest: IterationEvidence | null
  /**
   * The done configuration `latest` was gathered under. When it differs from `loop.done`, that
   * evidence cannot complete the loop; absent means it is taken to match.
   */
  latestDone?: LoopConfig['done']
  now: number
  hold: HoldSignals
  /** Queue items for `promptSource.kind === 'queue'`; absent is treated as an empty queue. */
  queue?: readonly LoopQueueItemView[]
  /** Set when `loop.adaptive` is; without it nothing has been observed yet. */
  adaptive?: AdaptiveDecisionContext
  /** Adaptive loops with a ledger: replaces `loop.caps`, which can't see every call. */
  budget?: LoopBudgetGate
}

export function pause(reason: PauseReason, detail?: string): LoopAction {
  return detail === undefined ? { kind: 'pause', reason } : { kind: 'pause', reason, detail }
}

function crashedAttemptCount(
  history: IterationRecord[],
  latest: IterationEvidence,
  state: LoopRuntimeState
): number {
  const attempts = new Set<number>([latest.attempt])
  for (const record of history) {
    if (record.n === latest.n && record.endReason === 'crashed') {
      attempts.add(record.attempt)
    }
  }
  return Math.max(attempts.size, state.consecutiveCrashesThisIteration)
}

function costUnmeasurable(
  state: LoopRuntimeState,
  history: IterationRecord[],
  latest: IterationEvidence | null
): boolean {
  const lastSettled =
    latest?.endReason === 'settled'
      ? latest
      : history.findLast((record) => record.endReason === 'settled')
  return lastSettled
    ? lastSettled.costUsd === null
    : state.iterationsCompleted > 0 && state.costUsd === null
}

function gatePause(refused: LoopBudgetGate['work']): LoopAction | null {
  return refused && pause(refused.reason, refused.detail)
}

export function timeCapPause({ loop, state, budget }: DecideNextInput): LoopAction | null {
  if (budget) {
    return gatePause(budget.sampling)
  }
  const { maxActiveMinutes } = loop.caps
  return maxActiveMinutes !== undefined && state.activeMs >= maxActiveMinutes * MS_PER_MINUTE
    ? pause('cap-time')
    : null
}

export function capPause(
  input: DecideNextInput,
  latest: IterationEvidence | null
): LoopAction | null {
  const { loop, state, history, budget } = input
  if (budget) {
    return gatePause(budget.work)
  }
  const maxIterations = state.maxIterationsGranted ?? loop.caps.maxIterations
  if (maxIterations !== undefined && state.iterationsCompleted >= maxIterations) {
    return pause('cap-iterations')
  }
  const timedOut = timeCapPause(input)
  if (timedOut) {
    return timedOut
  }
  const { maxCostUsd } = loop.caps
  if (maxCostUsd !== undefined && state.costUsd !== null && state.costUsd >= maxCostUsd) {
    return pause('cap-cost')
  }
  if (maxCostUsd !== undefined && costUnmeasurable(state, history, latest)) {
    return pause('cap-cost', 'usage-unavailable')
  }
  return null
}

/** The agent's own statement that its task is unfinished: what blocks it, else what it asks. */
export function unfinishedTaskMarker(
  latest: Pick<IterationEvidence, 'markers'>
): ParsedMarker | undefined {
  return (
    latest.markers.find((marker) => marker.kind === 'blocked') ??
    latest.markers.find((marker) => marker.kind === 'decide')
  )
}

/** Pauses for what the iteration touched or asked for, before any result of it is judged. */
export function requestPause(latest: IterationEvidence): LoopAction | null {
  if (latest.protectedPathHits.length > 0) {
    return pause('protected-path', latest.protectedPathHits.join(', '))
  }
  const marker = unfinishedTaskMarker(latest)
  return marker
    ? pause(marker.kind === 'blocked' ? 'agent-blocked' : 'agent-decide', marker.text)
    : null
}

export function usageLimitAction(
  loop: LoopConfig,
  latest: IterationEvidence,
  now: number
): LoopAction | null {
  const { usageLimit } = latest
  if (!usageLimit) {
    return null
  }
  if (loop.resumeAtLimitReset && usageLimit.resetsAt !== null) {
    const resumeAt = usageLimit.resetsAt + LIMIT_RESET_GRACE_MS
    return resumeAt > now ? { kind: 'wait', until: resumeAt, reason: 'limit-reset' } : null
  }
  return pause(
    'usage-limit',
    usageLimit.resetsAt === null ? usageLimit.provider : new Date(usageLimit.resetsAt).toISOString()
  )
}

export function resolveNextPrompt(
  input: DecideNextInput
): { promptSource: 'repeat' | { queueItemId: string } } | { exhausted: true } {
  const { promptSource } = input.loop
  if (promptSource.kind === 'repeat') {
    return { promptSource: 'repeat' }
  }
  const items = [...(input.queue ?? [])].sort((a, b) => a.position - b.position)
  const next =
    items.find((item) => item.state === 'in-flight') ??
    items.find((item) => item.state === 'pending')
  if (next) {
    return { promptSource: { queueItemId: next.id } }
  }
  const first = items[0]
  if (promptSource.repeatQueue && first) {
    return { promptSource: { queueItemId: first.id } }
  }
  return { exhausted: true }
}

function pacingWait(input: DecideNextInput): LoopAction | null {
  const { pacing } = input.loop
  const { state, now } = input
  if (pacing.kind !== 'interval') {
    return null
  }
  const until =
    pacing.anchor === 'wall-clock'
      ? state.nextWallClockTickAt
      : state.lastIterationEndedAt === null
        ? null
        : state.lastIterationEndedAt + pacing.minutes * MS_PER_MINUTE
  return until !== null && until > now ? { kind: 'wait', until, reason: 'pacing' } : null
}

export function holdWait(hold: HoldSignals): LoopAction | null {
  if (hold.userTyping) {
    return { kind: 'wait', until: 'user-idle', reason: 'user-typing' }
  }
  if (hold.awaitingApproval) {
    return { kind: 'wait', until: 'agent-idle', reason: 'agent-busy' }
  }
  return null
}

export const UNCONFIRMED_PROMPT_DETAIL =
  'The prompt may already have reached the agent. Check its tab, then resume to send it again, or stop.'

function unconfirmedPause(): LoopAction {
  return pause('unverifiable', UNCONFIRMED_PROMPT_DETAIL)
}

function settlementOutcome(latest: IterationEvidence, input: DecideNextInput): LoopAction | null {
  if (latest.endReason === 'crashed' || latest.settlement === 'crashed') {
    return crashedAttemptCount(input.history, latest, input.state) >= 2
      ? pause('crashed')
      : (gatePause(input.budget?.work ?? null) ?? { kind: 'retry-crashed', freshSession: true })
  }
  if (latest.settlement === 'unconfirmed') {
    return unconfirmedPause()
  }
  if (latest.endReason === 'interrupted') {
    return pause('interrupted-by-restart')
  }
  if (latest.endReason === 'stopped' || latest.settlement === 'aborted') {
    return pause('user')
  }
  if (latest.settlement === 'unverifiable') {
    return { kind: 'wait', until: 'agent-idle', reason: 'unverifiable' }
  }
  return null
}

/** Stop and pause requests, a lost connection, and an iteration that did not settle. */
export function interruptionAction(input: DecideNextInput): LoopAction | null {
  const { latest, hold } = input
  if (hold.stopRequested !== null) {
    return pause('user', 'stop-requested')
  }
  if (hold.userPaused) {
    // resume forgets the evidence, so an unconfirmed send has to be said now
    return latest?.settlement === 'unconfirmed' ? unconfirmedPause() : pause('user')
  }
  if (hold.connection === 'unverifiable') {
    return { kind: 'wait', until: 'agent-idle', reason: 'unverifiable' }
  }
  return latest ? settlementOutcome(latest, input) : null
}

/** The last gates before the agent is sent `promptSource`: approval, pacing, then holds. */
export function dispatchAction(
  input: DecideNextInput,
  promptSource: 'repeat' | { queueItemId: string }
): LoopAction {
  const { loop, latest, hold } = input
  if (latest && loop.askBeforeNext) {
    return pause('ask-before-next')
  }
  return (
    pacingWait(input) ??
    holdWait(hold) ?? {
      kind: 'start-iteration',
      freshSession: loop.sessionPolicy === 'fresh',
      promptSource
    }
  )
}
