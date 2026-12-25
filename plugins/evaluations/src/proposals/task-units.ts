import { z } from 'zod'
import { isCompleteQuality } from '@quirky/plugin-sdk/budget-reservations'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { tokenSchema } from '../evidence/evidence-records'
import { averageRange, sumRanges, UNKNOWN_RANGE, type UnitRange } from '../evidence/unit-range'
import {
  inAttemptOrder,
  inputRevisionDigest,
  type PatternRef,
  type PatternSignal,
  type RunObservation
} from './run-observation'

/** `presence` compares tasks with and without the pattern. `intervention` compares two responses. */
export const patternContrastSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('presence') }),
  z.strictObject({
    kind: z.literal('intervention'),
    taken: tokenSchema,
    instead: tokenSchema
  })
])

export type PatternContrast = z.infer<typeof patternContrastSchema>

/** `outside` never met the pattern, or got a response that isn't being compared. */
export type ExposureState = 'present' | 'absent' | 'unknown' | 'outside'

export type AttemptReading = {
  observation: RunObservation
  state: ExposureState
  /** Set only for an exposure that is known to come before the outcome. */
  signal: PatternSignal | null
  dropped: 'later_event' | 'undated_signal' | null
}

export type TaskUnit = {
  taskKey: string
  /** One key for all tasks of a project without a recorded family: any of them may be related. */
  familyKey: string
  hasFamily: boolean
  state: ExposureState
  /** Every attempt could be read, and all of them ran the same input revision. */
  isWhole: boolean
  outcome: 'succeeded' | 'failed' | 'unknown'
  costMicros: UnitRange
  durationMs: UnitRange
  humanMs: UnitRange
  readings: AttemptReading[]
}

function isIncomplete({ coverage, evidence }: RunObservation): boolean {
  return coverage === 'partial' || !isCompleteQuality(evidence.quality)
}

function timingProblem(
  { startedAt, endedAt, outcome }: RunObservation,
  { actionableAt }: PatternSignal
): AttemptReading['dropped'] {
  if (actionableAt === null || actionableAt < startedAt) {
    return 'undated_signal'
  }
  const settledAt = outcome.observedAt ?? endedAt
  if (settledAt === null) {
    return outcome.status === 'pending' ? null : 'undated_signal'
  }
  return actionableAt > settledAt ? 'later_event' : null
}

function exposureOf(signal: PatternSignal, contrast: PatternContrast): ExposureState {
  if (contrast.kind === 'presence') {
    return 'present'
  }
  const { intervention } = signal
  return intervention === null
    ? 'unknown'
    : intervention === contrast.taken
      ? 'present'
      : intervention === contrast.instead
        ? 'absent'
        : 'outside'
}

function readAttempt(
  observation: RunObservation,
  pattern: PatternRef,
  contrast: PatternContrast
): AttemptReading {
  const signals = observation.signals.filter(
    ({ pattern: { id, version } }) => id === pattern.id && version === pattern.version
  )
  const unknown: AttemptReading = { observation, state: 'unknown', signal: null, dropped: null }
  const present = signals.filter(({ presence }) => presence === 'present')
  if (present.length === 0) {
    const isAbsent =
      signals.length > 0 &&
      signals.every(({ presence }) => presence === 'absent') &&
      !isIncomplete(observation)
    const state = contrast.kind === 'presence' ? 'absent' : 'outside'
    return isAbsent ? { ...unknown, state } : unknown
  }
  const dated = present
    .filter((signal) => timingProblem(observation, signal) === null)
    .sort((left, right) => (left.actionableAt ?? 0) - (right.actionableAt ?? 0))
  const first = dated[0]
  if (first === undefined) {
    const problems = present.map((signal) => timingProblem(observation, signal))
    const dropped = problems.includes('undated_signal') ? 'undated_signal' : 'later_event'
    return { ...unknown, dropped }
  }
  return { observation, state: exposureOf(first, contrast), signal: first, dropped: null }
}

/** An attempt that hasn't ended may still add to its amounts. */
function amountRange({ endedAt }: RunObservation, value: number | null): UnitRange {
  return value === null ? UNKNOWN_RANGE : { low: value, high: endedAt === null ? null : value }
}

function costRange(observation: RunObservation, micros = observation.cost.micros): UnitRange {
  const { low, high } = amountRange(observation, micros)
  const { quality } = observation.cost
  return quality === 'unavailable'
    ? UNKNOWN_RANGE
    : { low, high: quality === 'partial' ? null : high }
}

function combinedState(
  readings: readonly AttemptReading[],
  contrast: PatternContrast,
  isEveryAttemptRead: boolean
): ExposureState {
  if (contrast.kind === 'presence') {
    return readings.some(({ state }) => state === 'present')
      ? 'present'
      : isEveryAttemptRead && readings.every(({ state }) => state === 'absent')
        ? 'absent'
        : 'unknown'
  }
  if (!isEveryAttemptRead) {
    return 'unknown'
  }
  // Only the first response is compared: a later one was chosen knowing how the first went.
  return (
    readings.find(({ state, signal }) => signal !== null || state === 'unknown')?.state ?? 'outside'
  )
}

function finalOutcome(
  last: RunObservation | undefined,
  unsettled: readonly RunObservation[]
): TaskUnit['outcome'] {
  if (
    last === undefined ||
    last.evidence.quality === 'unavailable' ||
    unsettled.some((attempt) => inAttemptOrder(attempt, last) > 0)
  ) {
    return 'unknown'
  }
  const { status } = last.outcome
  return status === 'succeeded' || status === 'failed' ? status : 'unknown'
}

/** One task, however many attempts it took. `unsettled` attempts exist but can't be read. */
export function toTaskUnit(
  taskKey: string,
  attempts: readonly RunObservation[],
  unsettled: readonly RunObservation[],
  pattern: PatternRef,
  contrast: PatternContrast
): TaskUnit {
  const ordered = [...attempts].sort(inAttemptOrder)
  const known = [...ordered, ...unsettled]
  const last = ordered.at(-1)
  const isEveryAttemptRead =
    last !== undefined &&
    unsettled.length === 0 &&
    new Set(ordered.map(({ attempt }) => attempt)).size === last.attempt
  const isOneRevision = new Set(ordered.map(inputRevisionDigest)).size <= 1
  const isWhole = isEveryAttemptRead && isOneRevision
  const readings = ordered.map((attempt) => readAttempt(attempt, pattern, contrast))
  const familyId = known.find((attempt) => attempt.familyId !== null)?.familyId ?? null
  const projectKey = known[0]?.cohort.projectKey ?? null
  const total = (rangeOf: (attempt: RunObservation) => UnitRange): UnitRange => {
    const { low, high } = sumRanges(ordered.map(rangeOf))
    return { low, high: isWhole ? high : null }
  }
  return {
    taskKey,
    familyKey: canonicalJson(['family', projectKey, familyId]),
    hasFamily: familyId !== null,
    state: isOneRevision ? combinedState(readings, contrast, isEveryAttemptRead) : 'unknown',
    isWhole,
    outcome: finalOutcome(last, unsettled),
    costMicros: total((attempt) => costRange(attempt)),
    durationMs: total((attempt) => amountRange(attempt, attempt.durationMs)),
    humanMs: total((attempt) => amountRange(attempt, attempt.humanMs)),
    readings
  }
}

/** What followed the first actionable signal, later attempts included. */
export function afterFirstSignal({ isWhole, readings }: TaskUnit): {
  costMicros: UnitRange
  timeMs: UnitRange
} {
  const index = readings.findIndex(({ signal }) => signal !== null)
  const first = readings[index]
  if (!isWhole || !first?.signal) {
    return { costMicros: UNKNOWN_RANGE, timeMs: UNKNOWN_RANGE }
  }
  const { signal, observation } = first
  const later = readings.slice(index + 1).map((reading) => reading.observation)
  return {
    costMicros: sumRanges([
      costRange(observation, signal.costAfterMicros),
      ...later.map((attempt) => costRange(attempt))
    ]),
    timeMs: sumRanges([
      amountRange(observation, signal.timeAfterMs),
      ...later.map((attempt) => amountRange(attempt, attempt.durationMs))
    ])
  }
}

/** One range per issue family. A family with an unknown part is unknown at that end. */
export function averageByFamily(
  tasks: readonly TaskUnit[],
  valueOf: (task: TaskUnit) => UnitRange
): UnitRange[] {
  const families = new Map<string, UnitRange[]>()
  for (const task of tasks) {
    families.set(task.familyKey, [...(families.get(task.familyKey) ?? []), valueOf(task)])
  }
  return [...families.values()].map(averageRange)
}
