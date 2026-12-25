import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { toMeasuredEffect, type MeasuredEffect } from '../evidence/evaluation-verdict'
import {
  decisionReason,
  evidenceQualitySchema,
  evidenceRefSchema,
  isCompleteQuality,
  sha256Schema,
  tokenSchema,
  type DecisionReason,
  type EvaluationMetric
} from '../evidence/evidence-records'
import {
  averageRange,
  subtractRanges,
  sumOrNull,
  UNKNOWN_RANGE,
  type UnitRange
} from '../evidence/unit-range'
import { pairedMetricInterval } from '../evidence/metric-interval'
import type { SearchObjective } from '../evidence/search-objective'
import type { SearchState } from './search-state'
import { searchProvenance } from './shortlist'

const count = z.number().int().nonnegative()

/** One finished search. `best` is its winner, or the baseline when it found none. */
export const searchRunSummarySchema = z.strictObject({
  searchId: tokenSchema,
  objectiveDigest: sha256Schema,
  seed: tokenSchema,
  /** What `best` measures. */
  targetMetricId: tokenSchema,
  workers: z.number().int().positive(),
  costMicros: count.nullable(),
  costQuality: evidenceQualitySchema.or(z.literal('none')),
  elapsedMs: count.nullable(),
  viableDigests: z.array(sha256Schema),
  best: z
    .strictObject({ low: z.number().nullable(), high: z.number().nullable() })
    .refine(({ low, high }) => low === null || high === null || low <= high, 'range_reversed'),
  /** What measured `best`. Its development score is biased upwards by having been picked. */
  evidence: evidenceRefSchema
})

export type SearchRunSummary = z.infer<typeof searchRunSummarySchema>

/** `outcome` comes from an independent evaluation after the freeze, never from the search itself. */
export function summarizeSearchRun(
  objective: SearchObjective,
  state: SearchState,
  outcome: Pick<SearchRunSummary, 'best' | 'evidence'>
): SearchRunSummary {
  const { totals } = searchProvenance(objective, state)
  return {
    searchId: state.searchId,
    objectiveDigest: state.objectiveDigest,
    seed: state.policy.seed,
    targetMetricId: objective.targetMetricId,
    workers: state.policy.workers,
    costMicros: totals.costMicros,
    costQuality: totals.quality,
    elapsedMs: totals.elapsedMs,
    viableDigests: totals.viableDigests,
    ...outcome
  }
}

const searchModePairSchema = z.strictObject({
  sequential: searchRunSummarySchema,
  parallel: searchRunSummarySchema
})

export type SearchModePair = z.infer<typeof searchModePairSchema>

export const searchModePolicySchema = z.strictObject({
  /** Largest allowed difference in spend, as a share of the larger one. */
  spendTolerance: z.number().min(0).max(0.5),
  /** Independent objectives. Several seeds of one objective count once. */
  minimumObjectives: z.number().int().positive(),
  confidence: z.number().min(0.8).max(0.999)
})

export type SearchModePolicy = z.infer<typeof searchModePolicySchema>

type ModeTotals = { sequential: number | null; parallel: number | null }

export type SearchModeComparison = {
  recommendation: 'sequential' | 'parallel'
  elapsedMs: ModeTotals
  costMicros: ModeTotals
  uniqueViable: { sequential: number; parallel: number }
  gain: MeasuredEffect
  objectives: number
  omittedPairs: number
  reasons: DecisionReason[]
}

const isWithinRange = (value: number, { min, max }: { min: number; max: number }): boolean =>
  min <= value && value <= max

function pairProblems(
  { sequential, parallel }: SearchModePair,
  metric: EvaluationMetric,
  spendTolerance: number
): DecisionReason[] {
  const runs = [sequential, parallel]
  const subject = `${sequential.searchId}/${parallel.searchId}`
  const evidenceIds = runs.map(({ evidence }) => evidence.id)
  const costs = runs.flatMap(({ costMicros, costQuality }) =>
    costMicros !== null && isCompleteQuality(costQuality) ? [costMicros] : []
  )
  const isSpendUnequal =
    costs.length === 2 &&
    Math.abs(costs[0] - costs[1]) > spendTolerance * Math.max(costs[0], costs[1])
  const checks: [boolean, string][] = [
    [
      sequential.objectiveDigest !== parallel.objectiveDigest || sequential.seed !== parallel.seed,
      'pair_not_matched'
    ],
    [runs.some(({ targetMetricId }) => targetMetricId !== metric.id), 'metric_mismatch'],
    [
      runs.some(({ best }) =>
        [best.low, best.high].some(
          (end) => end !== null && metric.range !== null && !isWithinRange(end, metric.range)
        )
      ),
      'value_out_of_range'
    ],
    [sequential.workers !== 1 || parallel.workers < 2, 'worker_counts_wrong'],
    [costs.length < 2, 'spend_unknown'],
    [isSpendUnequal, 'spend_not_equal'],
    [
      runs.some(
        ({ evidence }) =>
          evidence.origin !== 'independent' ||
          (evidence.partition !== 'validation' && evidence.partition !== 'holdout')
      ) || sequential.evidence.partition !== parallel.evidence.partition,
      'evidence_not_independent'
    ],
    [runs.some(({ evidence }) => !isCompleteQuality(evidence.quality)), 'evidence_incomplete'],
    [runs.some(({ evidence }) => evidence.nature !== 'measured'), 'evidence_simulated']
  ]
  return checks.flatMap(([isProblem, code]) =>
    isProblem ? [decisionReason(code, subject, evidenceIds)] : []
  )
}

/** Averages the seeds of one objective. A missing score counts as the worst the metric allows. */
function objectiveDelta(deltas: readonly UnitRange[], width: number | null): UnitRange {
  return averageRange(
    deltas.map(({ low, high }) => ({
      low: low ?? (width === null ? null : -width),
      high: high ?? width
    }))
  )
}

function total(values: (number | null)[]): number | null {
  return values.length === 0 ? null : sumOrNull(values)
}

function uniqueViable(runs: readonly SearchRunSummary[]): number {
  return new Set(
    runs.flatMap(({ objectiveDigest, viableDigests }) =>
      viableDigests.map((digest) => `${objectiveDigest}:${digest}`)
    )
  ).size
}

const evidenceOf = (pairs: readonly SearchModePair[]): string[] =>
  pairs.flatMap(({ sequential, parallel }) => [sequential.evidence.id, parallel.evidence.id])

/** Distinct results by objective and seed, and an empty list for a pair nobody can read. */
function pairsByRun(pairs: readonly SearchModePair[]): Map<string, SearchModePair[]> {
  const groups = new Map<string, SearchModePair[]>()
  pairs.forEach((pair, index) => {
    const parsed = searchModePairSchema.safeParse(pair)
    if (!parsed.success) {
      groups.set(`pair-${index}`, [])
      return
    }
    const { objectiveDigest, seed } = parsed.data.sequential
    const key = `${objectiveDigest}:${seed}`
    const group = groups.get(key) ?? []
    const digest = canonicalDigest('search-mode-pair', parsed.data)
    if (!group.some((known) => canonicalDigest('search-mode-pair', known) === digest)) {
      groups.set(key, [...group, parsed.data])
    }
  })
  return groups
}

/** One worker stays the default until several show a supported gain at the same spend. */
export function compareSearchModes(
  pairs: readonly SearchModePair[],
  metric: EvaluationMetric,
  policy: SearchModePolicy
): SearchModeComparison {
  const { spendTolerance, minimumObjectives, confidence } = searchModePolicySchema.parse(policy)
  const reasons: DecisionReason[] = []
  const usable: SearchModePair[] = []
  const deltas = new Map<string, UnitRange[]>()
  for (const [key, group] of pairsByRun(pairs)) {
    const [pair] = group
    const problems = !pair
      ? [decisionReason('run_malformed', key)]
      : group.length > 1
        ? [decisionReason('pair_conflict', key, evidenceOf(group))]
        : pairProblems(pair, metric, spendTolerance)
    reasons.push(...problems)
    if (problems.length === 0) {
      usable.push(pair)
    }
    const objective = pair?.sequential.objectiveDigest ?? key
    deltas.set(objective, [
      ...(deltas.get(objective) ?? []),
      problems.length === 0
        ? subtractRanges(pair.parallel.best, pair.sequential.best)
        : UNKNOWN_RANGE
    ])
  }
  // an amount outside its range broke the bound, so nothing can stand in for it
  const width =
    metric.category === 'quality' && metric.range ? metric.range.max - metric.range.min : null
  const units = [...deltas.values()].map((entries) => objectiveDelta(entries, width))
  const tail = (1 - confidence) / 2
  const gain = toMeasuredEffect(metric, pairedMetricInterval(metric, units, tail), [])
  const objectives = new Set(usable.map(({ sequential }) => sequential.objectiveDigest)).size
  const isShort = objectives < minimumObjectives
  const isSupported = gain.relation === 'better' && !isShort
  const evidenceIds = evidenceOf(usable)
  if (isShort) {
    reasons.push(decisionReason('objectives_short', String(objectives), evidenceIds))
  }
  reasons.push(
    decisionReason(
      gain.relation === 'better' ? 'parallel_gain_supported' : 'parallel_gain_not_supported',
      metric.id,
      evidenceIds
    )
  )
  const totals = (pick: (run: SearchRunSummary) => number | null): ModeTotals => ({
    sequential: total(usable.map(({ sequential }) => pick(sequential))),
    parallel: total(usable.map(({ parallel }) => pick(parallel)))
  })
  return {
    recommendation: isSupported ? 'parallel' : 'sequential',
    elapsedMs: totals(({ elapsedMs }) => elapsedMs),
    costMicros: totals(({ costMicros }) => costMicros),
    uniqueViable: {
      sequential: uniqueViable(usable.map(({ sequential }) => sequential)),
      parallel: uniqueViable(usable.map(({ parallel }) => parallel))
    },
    gain,
    objectives,
    omittedPairs: pairs.length - usable.length,
    reasons
  }
}
