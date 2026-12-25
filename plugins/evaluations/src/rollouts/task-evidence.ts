import { toMeasuredEffect, type MeasuredEffect } from '../evidence/evaluation-verdict'
import {
  isCompleteQuality,
  type EvaluationMetric,
  type Measurement
} from '../evidence/evidence-records'
import { independentDifference, type MeanInterval } from '../evidence/mean-interval'
import { exactRange, sumRanges, UNKNOWN_RANGE, type UnitRange } from '../evidence/unit-range'
import { metricMeanInterval } from '../evidence/metric-interval'
import { confirmsFailure, supportsPass, type LiveOutcome, type MeasuredValue } from './live-outcome'

/** `isSettled` once a final outcome was observed after the whole follow-up. */
export type ObservedRun = {
  runId: string
  taskId: string
  assignedAt: number
  outcome: LiveOutcome | null
  isSettled: boolean
}

type ConstraintReading = {
  status: 'passed' | 'failed' | 'unknown'
  evidenceIds: string[]
}

export function isSettled(
  outcome: LiveOutcome | null,
  assignedAt: number,
  followUpMs: number
): boolean {
  return outcome?.status === 'final' && outcome.observedAt >= assignedAt + followUpMs
}

/** A confirmed failure counts at once. A pass needs a settled run and complete evidence. */
export function runConstraint(
  { outcome, assignedAt, isSettled: settled }: ObservedRun,
  id: string
): ConstraintReading {
  const status = outcome?.constraints.find((entry) => entry.id === id)?.status
  const isKnown =
    outcome !== null &&
    ((status === 'failed' && confirmsFailure(outcome, assignedAt)) ||
      (status === 'passed' && settled && supportsPass(outcome, assignedAt)))
  return {
    status: isKnown && status ? status : 'unknown',
    evidenceIds: outcome?.evidence.map((entry) => entry.id) ?? []
  }
}

/** One failed run fails its task, even when a retry passed. */
export function taskConstraint(
  runs: readonly ObservedRun[],
  id: string
): ConstraintReading['status'] {
  const statuses = runs.map((run) => runConstraint(run, id).status)
  return statuses.includes('failed')
    ? 'failed'
    : statuses.length === 0 || statuses.includes('unknown')
      ? 'unknown'
      : 'passed'
}

export function runValue(metric: EvaluationMetric, run: ObservedRun): UnitRange {
  const { outcome } = run
  const entry: MeasuredValue | undefined =
    outcome && Object.hasOwn(outcome.measurements, metric.id)
      ? outcome.measurements[metric.id]
      : undefined
  if (!outcome || !entry || entry.value === null || !supportsPass(outcome, run.assignedAt)) {
    return UNKNOWN_RANGE
  }
  const isComplete = isCompleteQuality(entry.quality)
  if (metric.category === 'quality') {
    return isComplete && run.isSettled ? exactRange(entry.value) : UNKNOWN_RANGE
  }
  return entry.quality === 'unavailable'
    ? UNKNOWN_RANGE
    : { low: entry.value, high: isComplete && run.isSettled ? entry.value : null }
}

/**
 * Quality is that of the first run and unknown until it settles, so no retry can raise it. Cost, time
 * and effort add up over every retry.
 */
export function taskValue(metric: EvaluationMetric, runs: readonly ObservedRun[]): UnitRange {
  const values = inAssignedOrder(runs).map((run) => runValue(metric, run))
  const value =
    metric.category === 'quality'
      ? (values[0] ?? UNKNOWN_RANGE)
      : values.length === 0
        ? UNKNOWN_RANGE
        : sumRanges(values)
  const { range } = metric
  const isOutside = (end: number | null): boolean =>
    end !== null && (range === null ? end < 0 : end < range.min || end > range.max)
  return isOutside(value.low) || isOutside(value.high) ? UNKNOWN_RANGE : value
}

const inAssignedOrder = (runs: readonly ObservedRun[]): ObservedRun[] =>
  runs.toSorted((left, right) => left.assignedAt - right.assignedAt)

/** Every run of a task after its first one. */
export function retriesOf(runs: readonly ObservedRun[]): ObservedRun[] {
  return inAssignedOrder(runs).slice(1)
}

export function groupByTask(runs: readonly ObservedRun[]): ObservedRun[][] {
  return [...Map.groupBy(runs, ({ taskId }) => taskId).values()]
}

export type GroupEffect = {
  candidate: MeanInterval
  baseline: MeanInterval
  effect: MeasuredEffect
}

/** Two separate groups of tasks, so each side gets half of the error allowed at each end. */
export function compareGroups(input: {
  metric: EvaluationMetric
  confidence: number
  candidate: readonly UnitRange[]
  baseline: readonly UnitRange[]
  evidence: Measurement['evidence']
}): GroupEffect {
  const { metric, evidence } = input
  const tail = (1 - input.confidence) / 4
  const interval = (units: readonly UnitRange[]): MeanInterval =>
    metricMeanInterval(metric, units, tail)
  const candidate = interval(input.candidate)
  const baseline = interval(input.baseline)
  return {
    candidate,
    baseline,
    effect: toMeasuredEffect(metric, independentDifference(candidate, baseline), evidence)
  }
}
