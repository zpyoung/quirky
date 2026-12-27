import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { MIXED_COHORT_VALUE, type TaskCohort } from '../evidence/evidence-records'
import { descriptiveMeanInterval, type DescriptiveInterval } from '../evidence/mean-interval'
import { familyUnits, UNKNOWN_RANGE } from '../evidence/unit-range'
import {
  dimensionValue,
  GROUP_DIMENSIONS,
  hasCompleteSources,
  inAttemptOrder,
  inputRevisionDigest,
  snapshotDigest,
  taskKeyOf,
  usableObservations,
  type AnalysisSnapshot,
  type ExclusionReason,
  type GroupDimension,
  type ObservationWindow,
  type PatternRef,
  type RunObservation,
  type UsableObservations
} from './run-observation'
import {
  afterFirstSignal,
  toTaskUnit,
  type AttemptReading,
  type ExposureState,
  type PatternContrast,
  type TaskUnit
} from './task-units'

export type ExposureCounts = { present: number; absent: number; unknown: number }
export type OutcomeCounts = { succeeded: number; failed: number; unknown: number }

export type PatternBasis = {
  pattern: PatternRef
  contrast: PatternContrast
  window: ObservationWindow
  snapshotDigest: string
  isComplete: boolean
  groupBy: GroupDimension[]
  /** Every group is another chance of a false alarm. */
  groupsExamined: number
}

export type PatternGroup = {
  basis: PatternBasis
  key: Partial<Record<GroupDimension, string>>
  cohort: TaskCohort
  /** Null when the tasks didn't all start on one recorded revision. */
  inputRevision: string | null
  tasks: ExposureCounts
  /** Attempts, which say how often it happens but are not independent. */
  exposures: ExposureCounts
  outside: number
  droppedSignals: Record<NonNullable<AttemptReading['dropped']>, number>
  outcomes: { present: OutcomeCounts; absent: OutcomeCounts }
  /** Descriptive 95% intervals. Support is judged separately. */
  afterSignal: { costMicros: DescriptiveInterval; timeMs: DescriptiveInterval; unmeasured: number }
  supportingRunIds: string[]
  contraryRunIds: string[]
  evidenceIds: string[]
  /** Share of tasks whose exposure and outcome are both known. */
  coverage: number
  units: TaskUnit[]
}

export type PatternReport = {
  version: 1
  basis: PatternBasis
  groups: PatternGroup[]
  /** Tasks whose first run has no recorded value for a grouping dimension. */
  ungrouped: { runs: number; tasks: number }
  /** Sealed runs are not mentioned, not even as a count. */
  excluded: Partial<Record<ExclusionReason, number>>
}

export type AnalysisInput = {
  snapshot: AnalysisSnapshot
  pattern: PatternRef
  window: ObservationWindow
  groupBy: readonly GroupDimension[]
  contrast?: PatternContrast
}

const DESCRIPTIVE_TAIL = 0.025

function countBy<T extends string>(values: readonly T[], value: T): number {
  return values.filter((entry) => entry === value).length
}

function exposureCounts(states: readonly ExposureState[]): ExposureCounts {
  return {
    present: countBy(states, 'present'),
    absent: countBy(states, 'absent'),
    unknown: countBy(states, 'unknown')
  }
}

function outcomeCounts(units: readonly TaskUnit[], state: ExposureState): OutcomeCounts {
  const outcomes = units.filter((unit) => unit.state === state).map(({ outcome }) => outcome)
  return {
    succeeded: countBy(outcomes, 'succeeded'),
    failed: countBy(outcomes, 'failed'),
    unknown: countBy(outcomes, 'unknown')
  }
}

function sharedValue(values: readonly (string | null)[]): string | null {
  const distinct = new Set(values)
  return distinct.has(null) ? null : distinct.size === 1 ? (values[0] ?? null) : MIXED_COHORT_VALUE
}

/** The attempts that put the task on its side of the comparison. */
export function runIdsOf(units: readonly TaskUnit[]): string[] {
  const runIds = units.flatMap(({ state, readings }) =>
    readings.flatMap((reading) => (reading.state === state ? [reading.observation.runId] : []))
  )
  return [...new Set(runIds)].sort()
}

type TaskAttempts = {
  taskKey: string
  attempts: RunObservation[]
  unsettled: RunObservation[]
  /** Its first readable attempt places the task: a later one may already be a response. */
  first: RunObservation
}

function toTasks({ usable, unsettled }: UsableObservations): TaskAttempts[] {
  const read = Map.groupBy(usable, taskKeyOf)
  const unread = Map.groupBy(unsettled, taskKeyOf)
  return [...new Set([...read.keys(), ...unread.keys()])].flatMap((taskKey) => {
    const attempts = [...(read.get(taskKey) ?? [])].sort(inAttemptOrder)
    const others = [...(unread.get(taskKey) ?? [])].sort(inAttemptOrder)
    const first = attempts[0] ?? others[0]
    return first === undefined ? [] : [{ taskKey, attempts, unsettled: others, first }]
  })
}

function toGroup(basis: PatternBasis, members: readonly TaskAttempts[]): PatternGroup {
  const units = members.map(({ taskKey, attempts, unsettled }) =>
    toTaskUnit(taskKey, attempts, unsettled, basis.pattern, basis.contrast)
  )
  const readings = units.flatMap((unit) => unit.readings)
  const dropped = readings.flatMap((reading) => reading.dropped ?? [])
  const tasks = exposureCounts(units.map(({ state }) => state))
  const exposures = exposureCounts(readings.map(({ state }) => state))
  const present = units.filter(({ state }) => state === 'present')
  const after = new Map(present.map((unit) => [unit.taskKey, afterFirstSignal(unit)]))
  const interval = (amount: 'costMicros' | 'timeMs'): DescriptiveInterval =>
    descriptiveMeanInterval(
      familyUnits(
        present.map(({ taskKey, familyKey }) => ({
          familyId: familyKey,
          range: after.get(taskKey)?.[amount] ?? UNKNOWN_RANGE
        }))
      ),
      DESCRIPTIVE_TAIL
    )
  const withOutcome = (state: ExposureState, outcome: TaskUnit['outcome']): TaskUnit[] =>
    units.filter((unit) => unit.state === state && unit.outcome === outcome)
  const compared = units.filter(({ state }) => state !== 'outside')
  const known = compared.filter(
    ({ state, outcome }) => state !== 'unknown' && outcome !== 'unknown'
  )
  const firsts = members.map((member) => member.first)
  const [first] = firsts
  const revisions = new Set(
    members.flatMap(({ attempts }) => attempts.slice(0, 1).map(inputRevisionDigest))
  )
  return {
    basis,
    key: Object.fromEntries(
      basis.groupBy.map((dimension) => [
        dimension,
        first === undefined ? '' : (dimensionValue(first, dimension) ?? '')
      ])
    ),
    cohort: {
      projectKey: first?.cohort.projectKey ?? '',
      taskClass: sharedValue(firsts.map(({ cohort }) => cohort.taskClass)),
      risk: sharedValue(firsts.map(({ cohort }) => cohort.risk))
    },
    inputRevision: revisions.size === 1 ? ([...revisions][0] ?? null) : null,
    tasks,
    exposures: {
      ...exposures,
      unknown: exposures.unknown + members.flatMap(({ unsettled }) => unsettled).length
    },
    outside: units.length - compared.length,
    droppedSignals: {
      later_event: countBy(dropped, 'later_event'),
      undated_signal: countBy(dropped, 'undated_signal')
    },
    outcomes: {
      present: outcomeCounts(units, 'present'),
      absent: outcomeCounts(units, 'absent')
    },
    afterSignal: {
      costMicros: interval('costMicros'),
      timeMs: interval('timeMs'),
      unmeasured: [...after.values()].filter(
        ({ costMicros, timeMs }) => costMicros.high === null || timeMs.high === null
      ).length
    },
    supportingRunIds: runIdsOf(withOutcome('present', 'failed')),
    contraryRunIds: runIdsOf([
      ...withOutcome('present', 'succeeded'),
      ...withOutcome('absent', 'failed')
    ]),
    evidenceIds: [
      ...new Set(
        compared.flatMap((unit) => unit.readings.map(({ observation }) => observation.evidence.id))
      )
    ].sort(),
    coverage: compared.length === 0 ? 0 : known.length / compared.length,
    units
  }
}

/** Two projects are never pooled, so the project is always part of the group. */
export function analyzePattern(input: AnalysisInput): PatternReport {
  const { snapshot, pattern, window, contrast = { kind: 'presence' } } = input
  const groupBy = GROUP_DIMENSIONS.filter(
    (dimension) => dimension === 'project' || input.groupBy.includes(dimension)
  )
  const observations = usableObservations(snapshot, window)
  const keyOf = ({ first }: TaskAttempts): string | null => {
    const values = groupBy.map((dimension) => dimensionValue(first, dimension))
    return values.includes(null) ? null : canonicalJson(values)
  }
  const members = Map.groupBy(toTasks(observations), keyOf)
  const ungrouped = members.get(null) ?? []
  const groups = [...members].flatMap(([key, entries]) => (key === null ? [] : [{ key, entries }]))
  const isTracePattern = pattern.id.startsWith('trace-')
  const basis: PatternBasis = {
    pattern,
    contrast,
    window,
    snapshotDigest: snapshotDigest(snapshot),
    // A partial trace feed blocks only trace patterns; pipeline findings keep their own sources.
    isComplete: hasCompleteSources({
      ...snapshot,
      sources: snapshot.sources.filter((source) => isTracePattern || source.id !== 'pi-bolt.traces')
    }),
    groupBy,
    groupsExamined: groups.length
  }
  const counts: PatternReport['excluded'] = {}
  for (const { reason } of observations.excluded) {
    if (reason !== 'sealed_evidence') {
      counts[reason] = (counts[reason] ?? 0) + 1
    }
  }
  return {
    version: 1,
    basis,
    groups: groups
      .sort((left, right) => (left.key < right.key ? -1 : 1))
      .map(({ entries }) => toGroup(basis, entries)),
    ungrouped: {
      runs: ungrouped.flatMap(({ attempts, unsettled }) => [...attempts, ...unsettled]).length,
      tasks: ungrouped.length
    },
    excluded: counts
  }
}
