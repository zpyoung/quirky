import type { VisitOutcome } from '../verification/verification-visits'
import type { PatternRef, PatternSignal } from './run-observation'

export const REPEATED_FAILURE: PatternRef = { id: 'repeated-failure', version: 1 }
const RESTARTED_WORK: PatternRef = { id: 'restarted-work', version: 1 }
const NO_INDEPENDENT_REVIEW: PatternRef = { id: 'no-independent-review', version: 1 }
const PERSON_STEPPED_IN: PatternRef = { id: 'person-stepped-in', version: 1 }
const POOR_CONTEXT: PatternRef = { id: 'poor-context', version: 1 }
const WRONG_PARALLELISM: PatternRef = { id: 'wrong-parallelism', version: 1 }
const ESCAPED_DEFECTS: PatternRef = { id: 'escaped-defects', version: 1 }
const OVERRIDDEN_GATES: PatternRef = { id: 'overridden-gates', version: 1 }
const REDUNDANT_STAGES: PatternRef = { id: 'redundant-stages', version: 1 }
const HUMAN_REWORK: PatternRef = { id: 'human-rework', version: 1 }
const WASTED_REVIEW_ROUNDS: PatternRef = { id: 'wasted-review-rounds', version: 1 }
const PR_FAILURE_RISK: PatternRef = { id: 'pr-failure-risk', version: 1 }

/** A rule that changes gets a new version, so old and new findings are never compared as one. */
export const PATTERNS = [
  REPEATED_FAILURE,
  RESTARTED_WORK,
  NO_INDEPENDENT_REVIEW,
  PERSON_STEPPED_IN,
  POOR_CONTEXT,
  WRONG_PARALLELISM,
  ESCAPED_DEFECTS,
  OVERRIDDEN_GATES,
  REDUNDANT_STAGES,
  HUMAN_REWORK,
  WASTED_REVIEW_ROUNDS,
  PR_FAILURE_RISK
] as const

/** Every kind is looked for now; kept so the panel's empty state stays explicit. */
export const NOT_LOOKED_FOR: readonly string[] = []

export type PatternAttempt = {
  runId: string
  startedAt: number
  endedAt: number | null
  costMicros: number | null
  /** The run has ended and all its records could be read. Only then is anything absent. */
  isRead: boolean
  /** When people settled a decision of this run. */
  decidedAt: readonly number[]
}

type Look = {
  runId: string
  /** Looks at the same work, such as by overlapping reviewers. */
  turn: string
  at: number
  detector: { kind: string; id: string }
  outcome: VisitOutcome
  independent: boolean
  /** Exactly what this look was given. Null or absent when nobody recorded it: that alone proves nothing. */
  input?: string | null
}

/** One issue, or issues that share a run, with every attempt that counts. */
export type PatternTask = {
  attempts: readonly PatternAttempt[]
  looks: readonly Look[]
  /** When a person said that a review of the work had passed. */
  reviewedAt: readonly number[]
  /** The first time any of it was delivered. */
  deliveredAt: number | null
  /** Runs whose reviews say something about that delivery. */
  deliveryRunIds: ReadonlySet<string>
  /** It is known what became of the work, so without a delivery there won't be one. */
  isSettled: boolean
  /** A gate a person settled by overriding the objection, with the run it belonged to. */
  overridden?: readonly { runId: string; at: number }[]
  /** The first problem in the outcome window, when one is known. */
  problemAt?: number | null
  /** Human minutes recorded for the task. Null when nobody recorded any. */
  humanMs?: number | null
  /**
   * Finished stages that ran no session and that no look belonged to. A stage with sessions but
   * no look is ordinary work, not a redundant stage, so it never appears here.
   */
  quietStages?: readonly { runId: string; at: number }[]
  /** Runs with at least one finished stage, so a quiet stage's absence can be read. */
  finishedStageRuns?: readonly string[]
}

type Found = { presence: 'present'; at: number } | { presence: 'absent' | 'unknown' }
type Rule = (task: PatternTask, attempt: PatternAttempt, index: number) => Found

const ABSENT: Found = { presence: 'absent' }
const UNKNOWN: Found = { presence: 'unknown' }
const present = (times: readonly number[]): Found | null =>
  times.length > 0 ? { presence: 'present', at: Math.min(...times) } : null

/** Every failure after the first one by the same check or reviewer. One turn counts once. */
function repeatedFailures(looks: readonly Look[]): Look[] {
  const turns = new Map<string, Set<string>>()
  return looks
    .filter(
      ({ outcome, detector: { kind } }) =>
        outcome === 'failed' && (kind === 'check' || kind === 'review')
    )
    .toSorted((left, right) => left.at - right.at)
    .filter(({ turn, detector: { kind, id } }) => {
      const key = JSON.stringify([kind, id])
      const earlier = turns.get(key) ?? new Set()
      const isRepeat = earlier.size > 0 && !earlier.has(turn)
      turns.set(key, earlier.add(turn))
      return isRepeat
    })
}

const repeatedFailure: Rule = ({ looks }, { runId, isRead }) =>
  present(
    repeatedFailures(looks)
      .filter((look) => look.runId === runId)
      .map(({ at }) => at)
  ) ?? (isRead ? ABSENT : UNKNOWN)

const restartedWork: Rule = (_task, { startedAt }, index) =>
  index > 0 ? { presence: 'present', at: startedAt } : ABSENT

const noIndependentReview: Rule = (task, { isRead }, index) => {
  const { attempts, looks, reviewedAt, deliveredAt, deliveryRunIds, isSettled } = task
  if (deliveredAt === null) {
    return isSettled && isRead ? ABSENT : UNKNOWN
  }
  const counted = attempts.filter(
    ({ runId, startedAt }) => deliveryRunIds.has(runId) && startedAt <= deliveredAt
  )
  if (attempts[index] !== counted.at(-1)) {
    return isRead ? ABSENT : UNKNOWN
  }
  const isReviewed =
    reviewedAt.some((at) => at <= deliveredAt) ||
    looks.some(
      ({ runId, detector: { kind }, outcome, independent, at }) =>
        kind === 'review' &&
        outcome === 'passed' &&
        independent &&
        at <= deliveredAt &&
        deliveryRunIds.has(runId)
    )
  if (isReviewed) {
    return ABSENT
  }
  // An unread attempt may hold the review that seems to be missing.
  return counted.every((attempt) => attempt.isRead)
    ? { presence: 'present', at: deliveredAt }
    : UNKNOWN
}

const personSteppedIn: Rule = (_task, { decidedAt, isRead }) =>
  present(decidedAt) ?? (isRead ? ABSENT : UNKNOWN)

/**
 * A look that failed on one recorded input, then the same detector passed on a different recorded
 * input: the input itself changed between the two. A missing input record proves nothing — that
 * look stays unknown, never present and never absent.
 */
function poorContextTimes(looks: readonly Look[]): { runId: string; at: number }[] {
  const found: { runId: string; at: number }[] = []
  for (const look of looks) {
    if (look.outcome !== 'failed' || look.input === null || look.input === undefined) {
      continue
    }
    const later = looks.find(
      (other) =>
        other.runId === look.runId &&
        other.detector.kind === look.detector.kind &&
        other.detector.id === look.detector.id &&
        other.outcome === 'passed' &&
        other.input !== null &&
        other.input !== undefined &&
        other.input !== look.input &&
        other.at > look.at
    )
    if (later) {
      found.push({ runId: look.runId, at: later.at })
    }
  }
  return found
}

const poorContext: Rule = ({ looks }, { runId, isRead }) => {
  const found = present(
    poorContextTimes(looks)
      .filter((entry) => entry.runId === runId)
      .map(({ at }) => at)
  )
  if (found) {
    return found
  }
  const unrecorded = looks.some(
    (look) =>
      look.runId === runId &&
      look.outcome === 'failed' &&
      (look.input === null || look.input === undefined)
  )
  return isRead && !unrecorded ? ABSENT : UNKNOWN
}

/**
 * Independent reviewers of one turn judging the same recorded input and disagreeing. Healthy
 * disagreement — different inputs, or one reviewer catching what another missed on different
 * work — never counts, and a parallel look with no recorded input stays unknown.
 */
function parallelDisagreements(looks: readonly Look[]): { runId: string; at: number }[] {
  const reviews = looks.filter(
    ({ detector: { kind }, independent }) => kind === 'review' && independent
  )
  const found: { runId: string; at: number }[] = []
  for (const group of Map.groupBy(reviews, ({ runId, turn }) => `${runId}\n${turn}`).values()) {
    const recorded = group.filter(
      (look): look is Look & { input: string } => look.input !== null && look.input !== undefined
    )
    const byInput = Map.groupBy(recorded, ({ input }) => input)
    for (const sameInput of byInput.values()) {
      const outcomes = new Set(
        sameInput.map(({ outcome }) => outcome).filter((o) => o === 'passed' || o === 'failed')
      )
      if (sameInput.length > 1 && outcomes.size > 1) {
        found.push({ runId: sameInput[0].runId, at: Math.max(...sameInput.map(({ at }) => at)) })
      }
    }
  }
  return found
}

const wrongParallelism: Rule = ({ looks }, { runId, isRead }) => {
  const reviews = looks.filter(
    (look) => look.runId === runId && look.detector.kind === 'review' && look.independent
  )
  const unrecorded = reviews.some(({ input }) => input === null || input === undefined)
  return (
    present(
      parallelDisagreements(looks)
        .filter((entry) => entry.runId === runId)
        .map(({ at }) => at)
    ) ?? (isRead && !unrecorded ? ABSENT : UNKNOWN)
  )
}

/** A failed delivery look, or a recorded problem after delivery. Direct records, still only a candidate association until support is assessed. */
const escapedDefects: Rule = (task, { runId, isRead }, index) => {
  const { looks, deliveredAt, problemAt, isSettled, attempts } = task
  const times = looks
    .filter(
      ({ runId: id, detector: { kind }, outcome, at }) =>
        id === runId &&
        kind === 'delivery' &&
        outcome === 'failed' &&
        deliveredAt !== null &&
        at > deliveredAt
    )
    .map(({ at }) => at)
  if (
    index === attempts.length - 1 &&
    deliveredAt !== null &&
    problemAt !== null &&
    problemAt !== undefined &&
    problemAt > deliveredAt
  ) {
    times.push(problemAt)
  }
  return present(times) ?? (isRead && isSettled ? ABSENT : UNKNOWN)
}

const overriddenGates: Rule = (task, { runId, isRead }) =>
  present((task.overridden ?? []).filter((entry) => entry.runId === runId).map(({ at }) => at)) ??
  (isRead ? ABSENT : UNKNOWN)

/** A finished stage that ran no session and no look belonged to. It may be intentional: a candidate association, never proved waste. */
const redundantStages: Rule = (task, { runId, isRead }) =>
  present((task.quietStages ?? []).filter((entry) => entry.runId === runId).map(({ at }) => at)) ??
  (isRead && (task.finishedStageRuns ?? []).includes(runId) ? ABSENT : UNKNOWN)

/**
 * Recorded human time on a restarted task that ended in a recorded problem. Routine human time —
 * on a task that succeeded, or within a single attempt — is never counted as rework: it stays
 * absent only when the record shows no problem, and unknown when the record cannot tell.
 */
const humanRework: Rule = (task, attempt, index) => {
  const { humanMs, attempts, problemAt, isSettled } = task
  if (humanMs === null || humanMs === undefined) {
    return UNKNOWN
  }
  if (humanMs === 0) {
    return ABSENT
  }
  if (attempts.length === 1) {
    return UNKNOWN
  }
  if (problemAt !== null && problemAt !== undefined) {
    return index === 1 ? { presence: 'present', at: attempt.startedAt } : ABSENT
  }
  return isSettled ? ABSENT : UNKNOWN
}

/** A review failing again on the same recorded input in a later round, with no pass on that input between: the round changed nothing. */
function wastedReviewTimes(looks: readonly Look[]): { runId: string; at: number }[] {
  const failed = looks.filter(
    ({ detector: { kind }, outcome, input }) =>
      kind === 'review' && outcome === 'failed' && input !== null && input !== undefined
  )
  const found: { runId: string; at: number }[] = []
  for (const later of failed) {
    const repeated = failed.some(
      (earlier) =>
        earlier.runId === later.runId &&
        earlier.detector.id === later.detector.id &&
        earlier.input === later.input &&
        earlier.turn !== later.turn &&
        later.at > earlier.at &&
        !looks.some(
          (pass) =>
            pass.runId === later.runId &&
            pass.detector.kind === 'review' &&
            pass.detector.id === later.detector.id &&
            pass.outcome === 'passed' &&
            pass.input === later.input &&
            pass.at > earlier.at &&
            later.at > pass.at
        )
    )
    if (repeated) {
      found.push({ runId: later.runId, at: later.at })
    }
  }
  return found
}

const wastedReviewRounds: Rule = ({ looks }, { runId, isRead }) => {
  const found = present(
    wastedReviewTimes(looks)
      .filter((entry) => entry.runId === runId)
      .map(({ at }) => at)
  )
  if (found) {
    return found
  }
  const unrecorded = looks.some(
    (look) =>
      look.runId === runId &&
      look.detector.kind === 'review' &&
      look.outcome === 'failed' &&
      (look.input === null || look.input === undefined)
  )
  return isRead && !unrecorded ? ABSENT : UNKNOWN
}

/** Delivered while a pre-delivery failure had no recorded pass on the same input before delivery. */
const prFailureRisk: Rule = (task, { isRead }, index) => {
  const { attempts, looks, deliveredAt, deliveryRunIds, isSettled } = task
  if (deliveredAt === null) {
    return isSettled && isRead ? ABSENT : UNKNOWN
  }
  const counted = attempts.filter(
    ({ runId: id, startedAt }) => deliveryRunIds.has(id) && deliveredAt >= startedAt
  )
  if (attempts[index] !== counted.at(-1)) {
    return isRead ? ABSENT : UNKNOWN
  }
  if (!counted.every((attempt) => attempt.isRead)) {
    return UNKNOWN
  }
  const failing = looks.filter(
    (look) =>
      deliveryRunIds.has(look.runId) &&
      deliveredAt >= look.at &&
      look.outcome === 'failed' &&
      (look.detector.kind === 'check' || look.detector.kind === 'review')
  )
  const unsuperseded = failing.some(
    (look) =>
      !looks.some(
        (pass) =>
          pass.outcome === 'passed' &&
          pass.detector.kind === look.detector.kind &&
          pass.detector.id === look.detector.id &&
          deliveryRunIds.has(pass.runId) &&
          pass.at > look.at &&
          deliveredAt >= pass.at &&
          look.input !== null &&
          look.input !== undefined &&
          pass.input === look.input
      )
  )
  return unsuperseded ? { presence: 'present', at: deliveredAt } : ABSENT
}

const RULES: readonly (readonly [PatternRef, Rule])[] = [
  [REPEATED_FAILURE, repeatedFailure],
  [RESTARTED_WORK, restartedWork],
  [NO_INDEPENDENT_REVIEW, noIndependentReview],
  [PERSON_STEPPED_IN, personSteppedIn],
  [POOR_CONTEXT, poorContext],
  [WRONG_PARALLELISM, wrongParallelism],
  [ESCAPED_DEFECTS, escapedDefects],
  [OVERRIDDEN_GATES, overriddenGates],
  [REDUNDANT_STAGES, redundantStages],
  [HUMAN_REWORK, humanRework],
  [WASTED_REVIEW_ROUNDS, wastedReviewRounds],
  [PR_FAILURE_RISK, prFailureRisk]
]

function toSignal(pattern: PatternRef, attempt: PatternAttempt, found: Found): PatternSignal {
  const isPresent = found.presence === 'present'
  const at = isPresent ? found.at : null
  const { startedAt, endedAt, costMicros } = attempt
  return {
    pattern,
    presence: found.presence,
    actionableAt: at,
    // Nobody records what a run had cost by then, except at its start.
    costAfterMicros: at === startedAt ? costMicros : null,
    timeAfterMs: at === null || endedAt === null ? null : Math.max(0, endedAt - at),
    intervention: null
  }
}

/** Rules and no model, so looking costs nothing. The answer has one list for each attempt. */
export function detectPatterns(task: PatternTask): PatternSignal[][] {
  return task.attempts.map((attempt, index) =>
    RULES.map(([pattern, rule]) => toSignal(pattern, attempt, rule(task, attempt, index)))
  )
}
