import { isCompleteQuality } from '@quirky/plugin-sdk/budget-reservations'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import type { FrozenPlan } from './experiment-plan'
import type { TrialEvidence } from './trial-result'

/** Completions a projection assumes when the reader states none. It grants no authority. */
export const PAYBACK_VOLUME = 1_000

/** One arm's exact cost per verified completion. Null amounts are unknown, never zero. */
export type PaybackArm = {
  perSuccessMicros: number | null
  successes: number | null
  trials: number
}

export type PaybackInput = {
  experimentId: string
  verdictId: string
  candidateDigest: string
  /** Development spend that produced the candidate. Null while any part of it is unknown. */
  oneTimeMicros: number | null
  baseline: PaybackArm
  candidate: PaybackArm
  /** Quality, reliability, permission or protected-check violations already judged upstream. */
  blockers: readonly string[]
  currency: string
  volume?: number
}

export type PaybackEntry = PaybackInput & {
  volume: number
  unitSavingsMicros: number | null
  paybackCompletions: number | null
  projectedNetMicros: number | null
  isEligible: boolean
  reasons: DecisionReason[]
}

/**
 * Whether this candidate earns back its one-time cost, and when. Savings are per verified
 * completion; a cheaper candidate that breaks a quality or protected rule is never eligible,
 * and missing charges, no successes or mismatched currency never read as a guaranteed return.
 * Ordering entries changes no eligibility, access or routing: this grants no authority to run,
 * purchase or roll out anything.
 */
export function computePayback(input: PaybackInput): PaybackEntry {
  const volume = input.volume ?? PAYBACK_VOLUME
  const reasons: DecisionReason[] = []
  const block = (code: string): void => {
    reasons.push(decisionReason(code, input.experimentId))
  }
  if (input.currency !== 'USD') {
    block('currency_mismatch')
  }
  for (const code of input.blockers) {
    block(code)
  }
  if (input.baseline.perSuccessMicros === null) {
    block('baseline_cost_unknown')
  }
  if (input.candidate.perSuccessMicros === null) {
    block('candidate_cost_unknown')
  }
  if (input.baseline.successes === null || input.candidate.successes === null) {
    block('successes_unknown')
  } else if (input.baseline.successes === 0 || input.candidate.successes === 0) {
    block('no_successes')
  }
  if (input.oneTimeMicros === null) {
    block('one_time_unknown')
  }
  const unitSavingsMicros =
    input.baseline.perSuccessMicros !== null && input.candidate.perSuccessMicros !== null
      ? input.baseline.perSuccessMicros - input.candidate.perSuccessMicros
      : null
  if (unitSavingsMicros !== null && !(unitSavingsMicros > 0)) {
    block('no_positive_savings')
  }
  const isEligible = reasons.length === 0
  const paybackCompletions =
    unitSavingsMicros !== null && unitSavingsMicros > 0 && input.oneTimeMicros !== null
      ? Math.ceil(input.oneTimeMicros / unitSavingsMicros)
      : null
  const projectedNetMicros =
    unitSavingsMicros !== null && input.oneTimeMicros !== null
      ? volume * unitSavingsMicros - input.oneTimeMicros
      : null
  return {
    ...input,
    volume,
    unitSavingsMicros,
    paybackCompletions,
    projectedNetMicros,
    isEligible,
    reasons
  }
}

/**
 * Eligible entries first, by conservative projected net at the stated volume, then payback
 * sooner, then ID. Ineligible entries follow by ID. Sorting never changes an entry.
 */
export function rankPayback(entries: readonly PaybackEntry[]): PaybackEntry[] {
  return [...entries].sort((left, right) => {
    if (left.isEligible !== right.isEligible) {
      return left.isEligible ? -1 : 1
    }
    if (left.isEligible && right.isEligible) {
      const byNet = (right.projectedNetMicros ?? -1) - (left.projectedNetMicros ?? -1)
      if (byNet !== 0) {
        return byNet
      }
      const byPayback =
        (left.paybackCompletions ?? Number.MAX_SAFE_INTEGER) -
        (right.paybackCompletions ?? Number.MAX_SAFE_INTEGER)
      if (byPayback !== 0) {
        return byPayback
      }
    }
    return left.experimentId.localeCompare(right.experimentId)
  })
}

function armOf(
  evidence: readonly TrialEvidence[],
  armId: string,
  successMetricId: string | null
): PaybackArm {
  const ofArm = evidence.filter(({ trial }) => trial.armId === armId)
  const sent = ofArm.filter(({ result, usage }) => result !== null || usage.elapsedMs !== 0)
  const counted = ofArm.filter(({ result, reasons }) => result !== null && reasons.length === 0)
  const successes =
    successMetricId === null
      ? null
      : counted.filter(
          ({ result }) =>
            result?.status === 'completed' && result.measurements[successMetricId]?.value === 1
        ).length
  const isCostKnown =
    sent.every(({ usage }) => usage.costMicros !== null && isCompleteQuality(usage.costQuality)) &&
    successes !== null &&
    successes > 0
  const totalMicros = sent.reduce((sum, { usage }) => sum + (usage.costMicros ?? 0), 0)
  return {
    perSuccessMicros: isCostKnown ? Math.ceil(totalMicros / successes) : null,
    successes,
    trials: counted.length
  }
}

/**
 * One payback entry per verdict candidate, from the paired evidence and the search spend that
 * produced the candidate. Late receipts settle once in the budget fold, so a duplicate receipt
 * never changes the one-time cost; a search with any unknown operation has none.
 */
export function paybackEntriesOf(
  frozen: FrozenPlan,
  evidence: readonly TrialEvidence[],
  verdicts: readonly EvaluationVerdict[],
  oneTimeMicros: number | null,
  volume: number = PAYBACK_VOLUME
): PaybackEntry[] {
  const { plan } = frozen
  const successMetric = plan.metrics.find(
    ({ definition, role }) => role === 'primary' && definition.category === 'quality'
  )
  const successMetricId = successMetric?.definition.id ?? null
  const baseline = armOf(evidence, plan.baseline.armId, successMetricId)
  return verdicts.map((verdict, index) => {
    const arm = plan.candidates[index]
    const blockers = [
      ...(verdict.candidate.constraints.some(({ status }) => status !== 'passed') ||
      verdict.reasons.some(({ code }) =>
        ['constraint_failed', 'limit_failed', 'metric_worse'].includes(code)
      )
        ? ['critical_regression']
        : []),
      ...(verdict.outcome !== 'eligible' ? ['verdict_not_eligible'] : []),
      ...(plan.minimumEvidence.units > verdict.coverage.units ? ['sample_below_minimum'] : [])
    ]
    return computePayback({
      experimentId: plan.experimentId,
      verdictId: verdict.id,
      candidateDigest: verdict.candidate.configurationDigest,
      oneTimeMicros,
      baseline,
      candidate: armOf(evidence, arm.armId, successMetricId),
      blockers,
      currency: plan.limits.currency,
      volume
    })
  })
}
