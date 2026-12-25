import { toMeasuredEffect, type MeasuredEffect } from '../evidence/evaluation-verdict'
import {
  cohortKey,
  COST_UNIT,
  decisionReason,
  type DecisionReason,
  type EvaluationMetric,
  type TaskCohort
} from '../evidence/evidence-records'
import { independentDifference, type MeanInterval } from '../evidence/mean-interval'
import { exactRange, familyUnits, UNKNOWN_RANGE, type UnitRange } from '../evidence/unit-range'
import { metricMeanInterval } from '../evidence/metric-interval'
import type { Confounder } from './confounders'
import {
  runIdsOf,
  type ExposureCounts,
  type OutcomeCounts,
  type PatternGroup
} from './pattern-cohorts'
import {
  toRunBasis,
  type ObservationWindow,
  type PatternRef,
  type RunBasis
} from './run-observation'
import type { PatternContrast, TaskUnit } from './task-units'

export type SupportPolicy = {
  /** Independent issue families needed on each side. */
  minimumTasks: number
  minimumCoverage: number
  confidence: number
  /** Patterns, contrasts and metrics tried in one job. The groups are counted as well. */
  patternsExamined: number
  /** Quality is task success, cost is money, latency is run time, effort is human time. */
  metric: EvaluationMetric
}

export type PatternSupport = {
  status: 'supported' | 'observation'
  pattern: PatternRef
  contrast: PatternContrast
  cohort: TaskCohort
  /** The values that all compared tasks share. The cohort alone would claim more. */
  group: PatternGroup['key']
  window: ObservationWindow
  inputRevision: string | null
  snapshotDigest: string
  tasks: ExposureCounts
  outcomes: { present: OutcomeCounts; absent: OutcomeCounts }
  coverage: number
  metricId: string
  /** With the pattern minus without it. `worse` is harm. */
  effect: MeasuredEffect | null
  confounders: Confounder[]
  supportingRunIds: string[]
  contraryRunIds: string[]
  evidenceIds: string[]
  runBases: RunBasis[]
  reasons: DecisionReason[]
}

type MetricReader = { unit: string; read: (task: TaskUnit) => UnitRange }

function metricReader(metric: EvaluationMetric): MetricReader | null {
  switch (metric.category) {
    case 'quality': {
      const success = metric.direction === 'maximize' ? 1 : 0
      const isShare = metric.range?.min === 0 && metric.range.max === 1
      return isShare
        ? {
            unit: 'share',
            read: ({ outcome }) => {
              const value = outcome === 'succeeded' ? success : 1 - success
              return outcome === 'unknown' ? UNKNOWN_RANGE : exactRange(value)
            }
          }
        : null
    }
    case 'cost':
      return { unit: COST_UNIT, read: ({ costMicros }) => costMicros }
    case 'latency':
      return { unit: 'ms', read: ({ durationMs }) => durationMs }
    case 'effort':
      return { unit: 'ms', read: ({ humanMs }) => humanMs }
  }
}

function sideInterval(
  units: readonly TaskUnit[],
  state: 'present' | 'absent',
  reader: MetricReader,
  metric: EvaluationMetric,
  tail: number
): MeanInterval {
  const { range } = metric
  const read = (task: TaskUnit): UnitRange => {
    const value = reader.read(task)
    const isPossible = [value.low, value.high].every(
      (end) => end === null || range === null || (end >= range.min && end <= range.max)
    )
    return task.state === 'unknown' || !isPossible ? UNKNOWN_RANGE : value
  }
  // A task with an unknown exposure may belong to either side, so it widens both.
  const ranges = familyUnits(
    units
      .filter((unit) => unit.state === state || unit.state === 'unknown')
      .map((unit) => ({ familyId: unit.familyKey, range: read(unit) }))
  )
  return metricMeanInterval(metric, ranges, tail)
}

/** For success the outcome decides. For an amount, each side is held against the other's mean. */
function citedRuns(
  group: PatternGroup,
  metric: EvaluationMetric,
  reader: MetricReader | null,
  means: { present: MeanInterval; absent: MeanInterval } | null
): { supportingRunIds: string[]; contraryRunIds: string[] } {
  const { supportingRunIds, contraryRunIds } = group
  if (metric.category === 'quality' || reader === null || means === null) {
    return { supportingRunIds, contraryRunIds }
  }
  const sign = metric.direction === 'minimize' ? 1 : -1
  const matching = (
    state: 'present' | 'absent',
    reference: number | null,
    test: (excess: number) => boolean
  ): TaskUnit[] =>
    group.units.filter((unit) => {
      const { low, high } = reader.read(unit)
      return (
        unit.state === state &&
        reference !== null &&
        low !== null &&
        low === high &&
        test(sign * (low - reference))
      )
    })
  return {
    supportingRunIds: runIdsOf(matching('present', means.absent.estimate, (excess) => excess > 0)),
    contraryRunIds: runIdsOf([
      ...matching('present', means.absent.estimate, (excess) => excess <= 0),
      ...matching('absent', means.present.estimate, (excess) => excess >= 0)
    ])
  }
}

const EFFECT_REASONS = {
  worse: 'harm_supported',
  better: 'pattern_not_harmful',
  equal: 'no_effect',
  uncertain: 'effect_uncertain',
  unknown: 'effect_unknown'
} as const

/** Frequency never counts as support: only harm beyond the tolerance, against a real comparison. */
export function assessPatternSupport(
  group: PatternGroup,
  confounders: readonly Confounder[],
  policy: SupportPolicy
): PatternSupport {
  const { basis, units, evidenceIds, cohort } = group
  const { metric } = policy
  const comparisons = Math.max(1, policy.patternsExamined) * Math.max(1, basis.groupsExamined)
  // Half for each side, because the error of a difference is the sum of both.
  const tail = (1 - policy.confidence) / 2 / comparisons / 2
  const reader = metricReader(metric)
  const isObserved = reader !== null && reader.unit === metric.unit
  const means = isObserved
    ? {
        present: sideInterval(units, 'present', reader, metric, tail),
        absent: sideInterval(units, 'absent', reader, metric, tail)
      }
    : null
  const effect =
    means === null
      ? null
      : toMeasuredEffect(metric, independentDifference(means.present, means.absent), [
          { id: `snapshot:${basis.snapshotDigest}`, digest: basis.snapshotDigest }
        ])
  const blockers: DecisionReason[] = []
  const block = (isBlocked: boolean, code: string, subject: string | null = null): void => {
    if (isBlocked) {
      blockers.push(decisionReason(code, subject, evidenceIds))
    }
  }
  block(!basis.isComplete, 'sources_incomplete')
  block(cohortKey(cohort) === null, 'cohort_unknown')
  block(group.coverage < policy.minimumCoverage, 'coverage_below_minimum')
  for (const side of ['present', 'absent'] as const) {
    const families = new Set(
      units.filter(({ state }) => state === side).map(({ familyKey }) => familyKey)
    )
    block(families.size < policy.minimumTasks, 'too_few_tasks', side)
  }
  for (const dimension of new Set(
    confounders.filter((entry) => entry.explainsSplit).map((entry) => entry.dimension)
  )) {
    block(true, 'confounder_explains_split', dimension)
  }
  block(!isObserved, 'metric_not_observed', metric.id)
  block(
    effect !== null && effect.relation !== 'worse',
    EFFECT_REASONS[effect?.relation ?? 'unknown'],
    metric.id
  )
  const isSupported = blockers.length === 0
  const withoutFamily = units.filter(
    ({ hasFamily, state }) => !hasFamily && state !== 'outside'
  ).length
  const listed = [...new Set(confounders.map(({ dimension }) => dimension))]
  return {
    status: isSupported ? 'supported' : 'observation',
    pattern: basis.pattern,
    contrast: basis.contrast,
    cohort,
    group: group.key,
    window: basis.window,
    inputRevision: group.inputRevision,
    snapshotDigest: basis.snapshotDigest,
    tasks: group.tasks,
    outcomes: group.outcomes,
    coverage: group.coverage,
    metricId: metric.id,
    effect,
    confounders: [...confounders],
    ...citedRuns(group, metric, reader, means),
    evidenceIds,
    runBases: units
      .filter(({ state }) => state !== 'outside')
      .flatMap(({ readings }) => readings.map(({ observation }) => toRunBasis(observation)))
      .sort((left, right) => (left.observationId < right.observationId ? -1 : 1)),
    reasons: [
      ...blockers,
      ...(isSupported ? [decisionReason('harm_supported', metric.id, evidenceIds)] : []),
      ...listed.map((dimension) => decisionReason('confounder_listed', dimension)),
      ...(withoutFamily > 0
        ? [decisionReason('unrecorded_families_count_as_one', String(withoutFamily))]
        : [])
    ]
  }
}
