import type { BudgetQuality } from '@quirky/plugin-sdk/budget-reservations'
import { canonicalDigest } from '../evidence/canonical-digest'
import { toMeasuredEffect, type MeasuredEffect } from '../evidence/evaluation-verdict'
import {
  decisionReason,
  isCompleteQuality,
  type DecisionReason,
  type Measurement
} from '../evidence/evidence-records'
import type { MeanInterval, ValueBounds } from '../evidence/mean-interval'
import {
  averageRange,
  exactRange,
  subtractRanges,
  sumOrNull,
  UNKNOWN_RANGE,
  type UnitRange
} from '../evidence/unit-range'
import { metricMeanInterval, pairedMetricInterval } from '../evidence/metric-interval'
import {
  comparisonTail,
  coversCase,
  isLedgerCost,
  trialBounds,
  type FrozenPlan,
  type PlannedCase,
  type PlannedMetric
} from './experiment-plan'
import { trialDrift } from './runtime-drift'
import type { TrialEvidence } from './trial-result'
import { buildTrialSchedule } from './trial-schedule'

type CaseEffect = {
  caseId: string
  familyId: string
  metricId: string
  baseline: UnitRange
  candidate: UnitRange
  /** Candidate minus baseline. An unknown side leaves it as wide as the metric allows. */
  delta: UnitRange
  /** Repeats with an exact value on both sides. */
  completeRepeats: number
}

type OmittedPair = {
  blockId: string
  caseId: string
  repeat: number
  reasons: DecisionReason[]
}

type MetricEffect = {
  metricId: string
  baseline: MeanInterval
  candidate: MeanInterval
  delta: MeanInterval
  effect: MeasuredEffect
  /** Trials that measured more than the cap allows. Any one leaves both ends of an amount open. */
  overCap: string[]
  /** Standard deviation of exact paired deltas within a case. Null without repeated pairs. */
  repeatSpread: number | null
}

type ArmTotals = {
  /** Every trial that was sent, whatever came of it. Null when any amount is missing. */
  costMicros: number | null
  costQuality: BudgetQuality
  /** What is known to have been spent, so a missing amount doesn't hide the rest. */
  knownCostMicros: number
  elapsedMs: number | null
  interventionMs: number | null
  repairs: number | null
}

export type PairedReport = {
  armId: string
  /** Links the measurements to the exact results they came from. */
  source: { id: string; digest: string }
  cases: CaseEffect[]
  plannedPairs: number
  omitted: OmittedPair[]
  metrics: MetricEffect[]
  /** Issue families with at least one complete pair. */
  units: number
  unitsByKind: Record<string, number>
  totals: { baseline: ArmTotals; candidate: ArmTotals }
}

type Side = { evidence: TrialEvidence | null; problems: DecisionReason[] }
type Pair = {
  blockId: string
  planned: PlannedCase
  repeat: number
  baseline: Side
  candidate: Side
}

const isExact = ({ low, high }: UnitRange): boolean => low !== null && low === high

/** More money, time or repairs than the other arm was allowed makes a success incomparable. */
function allowanceProblems(
  { plan }: FrozenPlan,
  { trial, result, usage }: TrialEvidence
): DecisionReason[] {
  const { costMicros, activeMs } = plan.limits.perTrial
  return result?.status !== 'completed'
    ? []
    : (
        [
          ['cost_over_allowance', usage.costMicros, costMicros],
          ['time_over_allowance', usage.elapsedMs, activeMs],
          ['repairs_over_allowance', result.repairs, plan.maximumRepairs]
        ] as const
      ).flatMap(([code, used, allowed]) =>
        used !== null && used > allowed ? [decisionReason(code, trial.operationId)] : []
      )
}

function sideOf(frozen: FrozenPlan, evidence: TrialEvidence | null): Side {
  if (evidence === null) {
    return { evidence, problems: [decisionReason('result_missing')] }
  }
  const { trial, result, reasons } = evidence
  if (result === null) {
    return {
      evidence,
      problems: reasons.length > 0 ? reasons : [decisionReason('result_missing', trial.operationId)]
    }
  }
  const saysNothing = result.status === 'infrastructure-failed' || result.status === 'cancelled'
  return {
    evidence,
    problems: [
      ...reasons,
      ...trialDrift(frozen, result),
      ...allowanceProblems(frozen, evidence),
      ...(saysNothing
        ? [
            decisionReason(
              result.failureReason ?? result.status,
              trial.operationId,
              result.evidence.map(({ id }) => id)
            )
          ]
        : [])
    ]
  }
}

function measuredRange(
  { definition, failureValue }: PlannedMetric,
  { evidence, problems }: Side
): UnitRange {
  const { id, range, category } = definition
  const unknown: UnitRange =
    category === 'quality' && range ? { low: range.min, high: range.max } : UNKNOWN_RANGE
  const isUsable = problems.length === 0
  if (evidence !== null && isLedgerCost(definition)) {
    const { costMicros, costQuality } = evidence.usage
    return costMicros === null
      ? unknown
      : {
          low: costMicros,
          high: isUsable && isCompleteQuality(costQuality) ? costMicros : null
        }
  }
  const result = isUsable ? evidence?.result : null
  if (!result) {
    return unknown
  }
  if (result.status !== 'completed' && failureValue !== null) {
    return exactRange(failureValue)
  }
  const measured = Object.hasOwn(result.measurements, id) ? result.measurements[id] : null
  if (measured === null || measured.value === null || measured.quality === 'unavailable') {
    return unknown
  }
  // a partial cost, time or effort can only grow; a partial score could go either way
  return measured.quality !== 'partial'
    ? exactRange(measured.value)
    : category === 'quality'
      ? unknown
      : { low: measured.value, high: unknown.high }
}

function pairsOf(frozen: FrozenPlan, evidence: readonly TrialEvidence[], armId: string): Pair[] {
  const { baseline, cases } = frozen.plan
  const planned = new Map(cases.map((entry) => [entry.caseId, entry]))
  const delivered = new Map(evidence.map((entry) => [entry.trial.operationId, entry]))
  const blocks = Map.groupBy(buildTrialSchedule(frozen), ({ blockId }) => blockId)
  return [...blocks].flatMap(([blockId, trials]) => {
    const { caseId, repeat } = trials[0]
    const entry = planned.get(caseId)
    const side = (id: string): Side => {
      const trial = trials.find((candidate) => candidate.armId === id)
      return sideOf(frozen, (trial && delivered.get(trial.operationId)) ?? null)
    }
    return entry
      ? [
          {
            blockId,
            planned: entry,
            repeat,
            baseline: side(baseline.armId),
            candidate: side(armId)
          }
        ]
      : []
  })
}

function omittedPairs({ plan }: FrozenPlan, pairs: readonly Pair[]): OmittedPair[] {
  const deciding = plan.metrics.filter(({ role }) => role !== 'observed')
  return pairs.flatMap(({ blockId, planned, repeat, baseline, candidate }) => {
    const reasons = [baseline, candidate].flatMap((side) =>
      side.problems.length > 0
        ? side.problems
        : deciding
            .filter(
              (metric) => coversCase(metric, planned) && !isExact(measuredRange(metric, side))
            )
            .map(({ definition }) =>
              decisionReason(
                'metric_unmeasured',
                `${definition.id}:${side.evidence?.trial.operationId}`
              )
            )
    )
    return reasons.length > 0 ? [{ blockId, caseId: planned.caseId, repeat, reasons }] : []
  })
}

function spreadWithinCases(deltas: readonly (readonly number[])[]): number | null {
  const repeated = deltas.filter((values) => values.length > 1)
  if (repeated.length === 0) {
    return null
  }
  const squares = repeated.map((values) => {
    const center = values.reduce((sum, value) => sum + value, 0) / values.length
    return values.reduce((sum, value) => sum + (value - center) ** 2, 0)
  })
  const freedom = repeated.reduce((sum, values) => sum + values.length - 1, 0)
  return Math.sqrt(squares.reduce((sum, value) => sum + value, 0) / freedom)
}

/** One value per issue family, so repeats and sibling cases add precision but no independence. */
export function familyUnits(
  entries: readonly { familyId: string; range: UnitRange }[]
): UnitRange[] {
  return [...Map.groupBy(entries, ({ familyId }) => familyId).values()].map((family) =>
    averageRange(family.map(({ range }) => range))
  )
}

/** What the plan guarantees, unless a value already proved it wrong. */
export function heldBounds(bounds: ValueBounds, isExceeded: boolean): ValueBounds {
  return isExceeded ? { min: null, max: null } : bounds
}

function metricEffect(
  { plan }: FrozenPlan,
  metric: PlannedMetric,
  pairs: readonly Pair[],
  evidence: Measurement['evidence']
): { effect: MetricEffect; cases: CaseEffect[] } {
  const { definition } = metric
  const tail = comparisonTail(plan)
  const covered = pairs.filter(({ planned }) => coversCase(metric, planned))
  const byCase = [...Map.groupBy(covered, ({ planned }) => planned.caseId).values()].map(
    (repeats) => {
      const ranges = repeats.map((pair) => {
        const baseline = measuredRange(metric, pair.baseline)
        const candidate = measuredRange(metric, pair.candidate)
        return { baseline, candidate, delta: subtractRanges(candidate, baseline) }
      })
      const { caseId, familyId } = repeats[0].planned
      const exact = ranges.flatMap(({ delta }) =>
        delta.low !== null && isExact(delta) ? [delta.low] : []
      )
      const row: CaseEffect = {
        caseId,
        familyId,
        metricId: definition.id,
        baseline: averageRange(ranges.map(({ baseline }) => baseline)),
        candidate: averageRange(ranges.map(({ candidate }) => candidate)),
        delta: averageRange(ranges.map(({ delta }) => delta)),
        completeRepeats: exact.length
      }
      return { row, exact }
    }
  )
  const cases = byCase.map(({ row }) => row)
  const units = (side: 'baseline' | 'candidate' | 'delta'): UnitRange[] =>
    familyUnits(cases.map((row) => ({ familyId: row.familyId, range: row[side] })))
  const stated = trialBounds(plan, definition)
  // averages could hide a single trial over its cap, so each one is checked
  const overCap = covered.flatMap((pair) =>
    [pair.baseline, pair.candidate].flatMap((side) => {
      const { low } = measuredRange(metric, side)
      return side.evidence && low !== null && low > (stated.max ?? Infinity)
        ? [side.evidence.trial.operationId]
        : []
    })
  )
  const bounds = heldBounds(stated, overCap.length > 0)
  const level = (side: 'baseline' | 'candidate'): MeanInterval =>
    metricMeanInterval(definition, units(side), tail, bounds)
  const delta = pairedMetricInterval(definition, units('delta'), tail, bounds)
  return {
    cases,
    effect: {
      metricId: definition.id,
      baseline: level('baseline'),
      candidate: level('candidate'),
      delta,
      effect: toMeasuredEffect(definition, delta, evidence),
      overCap,
      repeatSpread: spreadWithinCases(byCase.map(({ exact }) => exact))
    }
  }
}

function armTotals(sides: readonly Side[]): ArmTotals {
  const evidence = sides.flatMap((side) => side.evidence ?? [])
  const isDelivered = evidence.length === sides.length
  const isComplete =
    isDelivered && evidence.every(({ usage }) => isCompleteQuality(usage.costQuality))
  const costs = evidence.map(({ usage }) => usage.costMicros)
  const knownCostMicros = costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0)
  // a trial that was never sent took no time and no help
  const sent = evidence.filter(({ usage, result }) => result !== null || usage.elapsedMs !== 0)
  const total = (values: readonly (number | null)[]): number | null =>
    isDelivered ? sumOrNull(values) : null
  return {
    costMicros: isComplete ? sumOrNull(costs) : null,
    costQuality: !isComplete
      ? 'partial'
      : evidence.some(({ usage }) => usage.costQuality === 'estimated')
        ? 'estimated'
        : 'reported',
    knownCostMicros,
    elapsedMs: total(evidence.map(({ usage }) => usage.elapsedMs)),
    interventionMs: total(sent.map(({ result }) => result?.interventionMs ?? null)),
    repairs: total(sent.map(({ result }) => result?.repairs ?? null))
  }
}

/**
 * Compares one arm with the baseline. The plan, not the results, says which pairs exist, so a
 * missing one widens the interval instead of dropping out of it.
 */
export function pairedEffects(
  frozen: FrozenPlan,
  evidence: readonly TrialEvidence[],
  armId: string
): PairedReport {
  const { plan, digest } = frozen
  const pairs = pairsOf(frozen, evidence, armId)
  const omitted = omittedPairs(frozen, pairs)
  const skipped = new Set(omitted.map(({ blockId }) => blockId))
  const complete = pairs.filter(({ blockId }) => !skipped.has(blockId))
  const familiesOf = (entries: readonly Pair[]): number =>
    new Set(entries.map(({ planned }) => planned.familyId)).size
  const sidesOf = (side: 'baseline' | 'candidate'): Side[] => pairs.map((pair) => pair[side])
  const used = [...sidesOf('baseline'), ...sidesOf('candidate')].flatMap(
    ({ evidence: delivered }) => delivered ?? []
  )
  const source = {
    id: plan.experimentId,
    digest: canonicalDigest('paired-results', [
      digest,
      armId,
      used.map(({ trial, result, reasons, usage }) => [trial.operationId, result, reasons, usage])
    ])
  }
  const measured = plan.metrics.map((metric) => metricEffect(frozen, metric, pairs, [source]))
  return {
    armId,
    source,
    cases: measured.flatMap(({ cases }) => cases),
    plannedPairs: pairs.length,
    omitted,
    metrics: measured.map(({ effect }) => effect),
    units: familiesOf(complete),
    unitsByKind: Object.fromEntries(
      [...Map.groupBy(complete, ({ planned }) => planned.kind)].map(([kind, entries]) => [
        kind,
        familiesOf(entries)
      ])
    ),
    totals: {
      baseline: armTotals(sidesOf('baseline')),
      candidate: armTotals(sidesOf('candidate'))
    }
  }
}

export function caseStrata({
  plan
}: FrozenPlan): { taskClass: string | null; risk: string | null; caseIds: ReadonlySet<string> }[] {
  const strata = Map.groupBy(plan.cases, ({ cohort: { taskClass, risk } }) =>
    canonicalDigest('stratum', [taskClass, risk])
  )
  return [...strata.values()].map((cases) => {
    const { taskClass, risk } = cases[0].cohort
    return { taskClass, risk, caseIds: new Set(cases.map(({ caseId }) => caseId)) }
  })
}
