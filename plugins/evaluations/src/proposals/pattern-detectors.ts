import type { VisitOutcome } from '../verification/verification-visits'
import type { PatternRef, PatternSignal } from './run-observation'

export const REPEATED_FAILURE: PatternRef = { id: 'repeated-failure', version: 1 }
const RESTARTED_WORK: PatternRef = { id: 'restarted-work', version: 1 }
const NO_INDEPENDENT_REVIEW: PatternRef = { id: 'no-independent-review', version: 1 }
const PERSON_STEPPED_IN: PatternRef = { id: 'person-stepped-in', version: 1 }

/** A rule that changes gets a new version, so old and new findings are never compared as one. */
export const PATTERNS = [
  REPEATED_FAILURE,
  RESTARTED_WORK,
  NO_INDEPENDENT_REVIEW,
  PERSON_STEPPED_IN
] as const

/** Nothing records these yet, so the panel has to say that nobody looked. */
export const NOT_LOOKED_FOR = [
  'poor-context',
  'wrong-parallelism',
  'escaped-defects',
  'overridden-gates',
  'redundant-stages',
  'human-rework'
] as const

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

const RULES: readonly (readonly [PatternRef, Rule])[] = [
  [REPEATED_FAILURE, repeatedFailure],
  [RESTARTED_WORK, restartedWork],
  [NO_INDEPENDENT_REVIEW, noIndependentReview],
  [PERSON_STEPPED_IN, personSteppedIn]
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
