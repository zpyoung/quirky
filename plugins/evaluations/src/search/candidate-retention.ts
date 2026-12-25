import {
  compareCandidates,
  compareMeasurements,
  type ObjectiveMeasurement
} from '@quirky/plugin-sdk/objective-comparison'
import {
  decisionReason,
  toSdkMetric,
  type DecisionReason,
  type EvaluationMetric
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import {
  searchComparison,
  searchTarget,
  toSearchCandidate,
  withUnknownSpread,
  type DevelopmentScore
} from './development-score'
import type { ScoredAttempt } from './search-state'

export type RankedCandidate = {
  standing: 'best' | 'alternative' | 'rejected'
  /** Development results show a possible gain over the baseline and no supported loss of target. */
  isWorthValidating: boolean
  hasSupportedGain: boolean
  reasons: DecisionReason[]
}

export type CandidateRanking = {
  bestAttemptId: string | null
  candidates: Map<string, RankedCandidate>
}

function measurementOf(score: DevelopmentScore, metricId: string) {
  const measurements = withUnknownSpread(score.result.measurements)
  return Object.hasOwn(measurements, metricId) ? measurements[metricId] : undefined
}

export function targetRelation(
  objective: SearchObjective,
  left: DevelopmentScore,
  right: DevelopmentScore
) {
  const target = searchTarget(objective)
  return compareMeasurements(
    toSdkMetric(target),
    measurementOf(left, target.id),
    measurementOf(right, target.id)
  )
}

function pointOf(measurement: ObjectiveMeasurement | undefined) {
  return measurement && { ...measurement, uncertainty: null }
}

function hasPossibleGain(
  metrics: readonly EvaluationMetric[],
  targetId: string,
  candidate: DevelopmentScore,
  baseline: DevelopmentScore
): boolean {
  return metrics.some((metric) => {
    const [left, right] = [measurementOf(candidate, metric.id), measurementOf(baseline, metric.id)]
    const sdkMetric = toSdkMetric(metric)
    return (
      compareMeasurements(sdkMetric, left, right).relation === 'better' ||
      (metric.id === targetId &&
        compareMeasurements(sdkMetric, pointOf(left), pointOf(right)).relation === 'better')
    )
  })
}

/**
 * Constraints and limits come first. Only a supported gain on the target moves the best revision,
 * replayed in planned order so that a race between workers can't change the result.
 */
export function rankCandidates(
  objective: SearchObjective,
  baseline: DevelopmentScore,
  attempts: readonly ScoredAttempt[]
): CandidateRanking {
  const report = compareCandidates(
    searchComparison(objective),
    [baseline, ...attempts.map(({ score }) => score)].map((score) =>
      toSearchCandidate(objective, score)
    )
  )
  if (report.status === 'unreadable') {
    throw new Error(`search_comparison_unreadable:${report.reason}`)
  }
  const rows = report.rows.slice(1)
  const isFeasible = (index: number): boolean =>
    rows[index].standing === 'frontier' || rows[index].standing === 'dominated'
  let best: ScoredAttempt | null = null
  for (const [index, attempt] of attempts.entries()) {
    const { relation } = targetRelation(objective, attempt.score, best?.score ?? baseline)
    if (isFeasible(index) && relation === 'better') {
      best = attempt
    }
  }
  const bestAttemptId = best?.attemptId ?? null
  const candidates = new Map<string, RankedCandidate>()
  attempts.forEach(({ attemptId, score }, index) => {
    const { standing, reasons } = rows[index]
    const evidenceIds = score.evidence.map(({ id }) => id)
    const { relation } = targetRelation(objective, score, baseline)
    candidates.set(attemptId, {
      standing: !isFeasible(index)
        ? 'rejected'
        : attemptId === bestAttemptId
          ? 'best'
          : 'alternative',
      isWorthValidating:
        standing === 'frontier' &&
        relation !== 'worse' &&
        hasPossibleGain(objective.metrics, objective.targetMetricId, score, baseline),
      hasSupportedGain: relation === 'better',
      reasons: [
        ...(standing === 'infeasible' || isFeasible(index)
          ? []
          : [decisionReason('inconclusive', null, evidenceIds)]),
        ...(isFeasible(index) && relation !== 'better'
          ? [decisionReason('no_supported_gain', objective.targetMetricId, evidenceIds)]
          : []),
        ...reasons.map(({ code, subject }) => decisionReason(code, subject, evidenceIds))
      ]
    })
  })
  return { bestAttemptId, candidates }
}

/** Whether the whole supported range is at the agreed target or past it. */
export function reachesTarget(objective: SearchObjective, score: DevelopmentScore): boolean {
  const target = searchTarget(objective)
  const measurement = measurementOf(score, target.id)
  return (
    objective.targetValue !== null &&
    measurement !== undefined &&
    compareMeasurements({ ...toSdkMetric(target), tolerance: 0 }, measurement, {
      ...measurement,
      value: objective.targetValue,
      uncertainty: null
    }).noWorse
  )
}
