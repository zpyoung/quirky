import {
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import type { ExperimentArm, FrozenPlan } from './experiment-plan'
import type { TrialEvidence } from './trial-result'
import type { DeliveryJoin } from './payback-delivery'

/** Completions a projection assumes when the reader states none. It grants no authority. */
export const PAYBACK_VOLUME = 1_000
/** Months the assumed volume is spread over, when the reader states none. */
export const PAYBACK_HORIZON_MONTHS = 12

/**
 * One arm's exact cost per verified completion, plus the range the verdict's own measurement
 * uncertainty allows. A null bound means the range could not be read: never treat it as exact.
 * Null amounts are unknown, never zero.
 */
export type PaybackArm = {
  perSuccessMicros: number | null
  perSuccessLowMicros?: number | null
  perSuccessHighMicros?: number | null
  successes: number | null
  trials: number
}

export type PaybackInput = {
  experimentId: string
  verdictId: string
  candidateDigest: string
  /** The candidate arm this verdict belongs to, joined by digest. Null when no arm matches. */
  armId: string | null
  /** Development spend that produced the candidate. Null while any part of it is unknown. */
  oneTimeMicros: number | null
  baseline: PaybackArm
  candidate: PaybackArm
  /** Quality, reliability, permission or protected-check violations already judged upstream. */
  blockers: readonly string[]
  currency: string
  volume?: number
  horizonMonths?: number
  /** Authoritative FAB-17 delivery join. Null or absent: no realized claim may be made. */
  delivery?: DeliveryJoin | null
}

export type PaybackEntry = PaybackInput & {
  volume: number
  horizonMonths: number
  unitSavingsMicros: number | null
  unitSavingsLowMicros: number | null
  unitSavingsHighMicros: number | null
  paybackCompletions: number | null
  projectedNetMicros: number | null
  /** Net at the lesser of the offline conservative saving and the realized saving. */
  conservativeProjectedNetMicros: number | null
  conservativePaybackCompletions: number | null
  /** The counts above are the offline trial estimate. Realized delivery savings stay separate. */
  savingsBasis: 'offline-estimate'
  delivery: DeliveryJoin | null
  realizedUnitSavingsMicros: number | null
  realizedGrossSavingsMicros: number | null
  realizedPaybackCompletions: number | null
  realizedProjectedNetMicros: number | null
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
  const horizonMonths = input.horizonMonths ?? PAYBACK_HORIZON_MONTHS
  const reasons: DecisionReason[] = []
  const block = (code: string): void => {
    if (!reasons.some((reason) => reason.code === code)) {
      reasons.push(decisionReason(code, input.experimentId))
    }
  }
  const product = (left: number, right: number): number | null => {
    const value = left * right
    return Number.isSafeInteger(value) ? value : null
  }
  const oneTimeMicros =
    input.oneTimeMicros !== null && Number.isSafeInteger(input.oneTimeMicros)
      ? input.oneTimeMicros
      : null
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
  if (oneTimeMicros === null) {
    block('one_time_unknown')
  }
  // Authoritative delivery is a separate basis: absent, partial, ambiguous or mismatched
  // delivery never supports a positive claim, however good the offline estimate looks.
  const delivery = input.delivery ?? null
  const deliveryBlock = (state: DeliveryJoin['baseline']['state']): void => {
    if (state === 'complete') {
      return
    }
    block(
      state === 'ambiguous'
        ? 'delivery_ambiguous'
        : state === 'partial'
          ? 'delivery_partial'
          : state === 'currency-mismatch'
            ? 'currency_mismatch'
            : state === 'no-success'
              ? 'no_successes'
              : 'delivery_unknown'
    )
  }
  if (delivery === null) {
    block('delivery_unknown')
  } else {
    deliveryBlock(delivery.baseline.state)
    deliveryBlock(delivery.candidate.state)
    for (const arm of [delivery.baseline, delivery.candidate]) {
      if (arm.currency !== null && arm.currency !== input.currency) {
        block('currency_mismatch')
      }
    }
  }
  const unitSavingsMicros =
    input.baseline.perSuccessMicros !== null && input.candidate.perSuccessMicros !== null
      ? input.baseline.perSuccessMicros - input.candidate.perSuccessMicros
      : null
  if (unitSavingsMicros !== null && !(unitSavingsMicros > 0)) {
    block('no_positive_savings')
  }
  // Conservative savings use the worst bound each side's uncertainty allows. A range that was
  // attempted but unreadable, or one crossing zero, can never support a positive recommendation.
  const boundOf = (arm: PaybackArm, side: 'perSuccessLowMicros' | 'perSuccessHighMicros') =>
    arm[side] === undefined ? arm.perSuccessMicros : arm[side]
  const baselineLow = boundOf(input.baseline, 'perSuccessLowMicros')
  const baselineHigh = boundOf(input.baseline, 'perSuccessHighMicros')
  const candidateLow = boundOf(input.candidate, 'perSuccessLowMicros')
  const candidateHigh = boundOf(input.candidate, 'perSuccessHighMicros')
  const isRangeUnreadable =
    input.baseline.perSuccessLowMicros === null ||
    input.baseline.perSuccessHighMicros === null ||
    input.candidate.perSuccessLowMicros === null ||
    input.candidate.perSuccessHighMicros === null
  const unitSavingsLowMicros =
    baselineLow !== null && candidateHigh !== null ? baselineLow - candidateHigh : null
  const unitSavingsHighMicros =
    baselineHigh !== null && candidateLow !== null ? baselineHigh - candidateLow : null
  if (
    unitSavingsMicros !== null &&
    unitSavingsMicros > 0 &&
    (isRangeUnreadable || unitSavingsLowMicros === null || !(unitSavingsLowMicros > 0))
  ) {
    block('effect_uncertain')
  }
  const conservativeSavings = isRangeUnreadable ? null : unitSavingsLowMicros
  const paybackCompletions =
    conservativeSavings !== null && conservativeSavings > 0 && oneTimeMicros !== null
      ? Math.ceil(oneTimeMicros / conservativeSavings)
      : null
  const offlineGross = conservativeSavings !== null ? product(volume, conservativeSavings) : null
  if (conservativeSavings !== null && conservativeSavings > 0 && offlineGross === null) {
    block('effect_uncertain')
  }
  const projectedNetMicros =
    offlineGross !== null && oneTimeMicros !== null ? offlineGross - oneTimeMicros : null
  // Realized savings subtract delivery from delivery only. The offline one-time cost is
  // subtracted once here, never mixed into a per-success delivery figure.
  const realizedUnitSavingsMicros =
    delivery !== null &&
    delivery.baseline.state === 'complete' &&
    delivery.candidate.state === 'complete' &&
    delivery.baseline.perSuccessMicros !== null &&
    delivery.candidate.perSuccessMicros !== null
      ? delivery.baseline.perSuccessMicros - delivery.candidate.perSuccessMicros
      : null
  if (realizedUnitSavingsMicros !== null && !(realizedUnitSavingsMicros > 0)) {
    block('no_positive_savings')
  }
  const realizedGrossSavingsMicros =
    realizedUnitSavingsMicros !== null ? product(volume, realizedUnitSavingsMicros) : null
  if (
    realizedUnitSavingsMicros !== null &&
    realizedUnitSavingsMicros > 0 &&
    realizedGrossSavingsMicros === null
  ) {
    block('effect_uncertain')
  }
  const realizedPaybackCompletions =
    realizedUnitSavingsMicros !== null && realizedUnitSavingsMicros > 0 && oneTimeMicros !== null
      ? Math.ceil(oneTimeMicros / realizedUnitSavingsMicros)
      : null
  const realizedProjectedNetMicros =
    realizedGrossSavingsMicros !== null && oneTimeMicros !== null
      ? realizedGrossSavingsMicros - oneTimeMicros
      : null
  const combinedSavings =
    conservativeSavings !== null && realizedUnitSavingsMicros !== null
      ? Math.min(conservativeSavings, realizedUnitSavingsMicros)
      : null
  const combinedGross = combinedSavings !== null ? product(volume, combinedSavings) : null
  if (combinedSavings !== null && combinedSavings > 0 && combinedGross === null) {
    block('effect_uncertain')
  }
  const conservativeProjectedNetMicros =
    combinedGross !== null && oneTimeMicros !== null ? combinedGross - oneTimeMicros : null
  const conservativePaybackCompletions =
    combinedSavings !== null && combinedSavings > 0 && oneTimeMicros !== null
      ? Math.ceil(oneTimeMicros / combinedSavings)
      : null
  return {
    ...input,
    volume,
    horizonMonths,
    unitSavingsMicros,
    unitSavingsLowMicros,
    unitSavingsHighMicros,
    paybackCompletions,
    projectedNetMicros,
    conservativeProjectedNetMicros,
    conservativePaybackCompletions,
    savingsBasis: 'offline-estimate',
    delivery,
    realizedUnitSavingsMicros,
    realizedGrossSavingsMicros,
    realizedPaybackCompletions,
    realizedProjectedNetMicros,
    isEligible: reasons.length === 0,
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
      const byNet =
        (right.conservativeProjectedNetMicros ?? right.projectedNetMicros ?? -1) -
        (left.conservativeProjectedNetMicros ?? left.projectedNetMicros ?? -1)
      if (byNet !== 0) {
        return byNet
      }
      const byPayback =
        (left.conservativePaybackCompletions ??
          left.paybackCompletions ??
          Number.MAX_SAFE_INTEGER) -
        (right.conservativePaybackCompletions ??
          right.paybackCompletions ??
          Number.MAX_SAFE_INTEGER)
      if (byPayback !== 0) {
        return byPayback
      }
    }
    return left.experimentId.localeCompare(right.experimentId)
  })
}

/**
 * One arm's exact cost per verified completion. A trial counts as sent when it has a result or
 * was charged anything, even with zero recorded duration: excluding charged work would flatter
 * the arm. Verified successes are completed trials whose hidden-tests measurement is a pass;
 * without that metric in the plan, nobody can say how many verified completions there were.
 */
export function armPaybackOf(
  evidence: readonly TrialEvidence[],
  armId: string,
  successMetricId: string | null
): PaybackArm {
  const ofArm = evidence.filter(({ trial }) => trial.armId === armId)
  const sent = ofArm.filter(
    ({ result, usage }) =>
      result !== null ||
      usage.costMicros !== null ||
      (usage.elapsedMs !== null && usage.elapsedMs !== 0)
  )
  const counted = ofArm.filter(({ result, reasons }) => result !== null && reasons.length === 0)
  const successes =
    successMetricId === null
      ? null
      : counted.filter(
          ({ result }) =>
            result?.status === 'completed' && result.measurements[successMetricId]?.value === 1
        ).length
  // An estimated reading is complete but still an estimate: only a reported cost can name an
  // exact per-success cost, however complete the ledger around it is.
  const totalMicros = sent.reduce((sum, { usage }) => sum + (usage.costMicros ?? 0), 0)
  const isCostKnown =
    sent.every(({ usage }) => usage.costMicros !== null && usage.costQuality === 'reported') &&
    successes !== null &&
    successes > 0 &&
    Number.isSafeInteger(totalMicros)
  return {
    perSuccessMicros: isCostKnown ? Math.ceil(totalMicros / successes) : null,
    successes,
    trials: counted.length
  }
}

/** The range a verdict's cost and pass-share uncertainties allow for cost per verified completion. */
function perSuccessRangeOf(
  side: EvaluationVerdict['candidate'],
  costMetricId: string | null
): { low: number | null; high: number | null } {
  const cost = costMetricId === null ? undefined : side.measurements[costMetricId]
  const share = side.measurements['hidden-tests-passed']
  if (!cost || !share || cost.value === null || share.value === null) {
    return { low: null, high: null }
  }
  const bound = (measurement: typeof cost, edge: 'low' | 'high'): number | null =>
    measurement.uncertainty === null || measurement.uncertainty === undefined
      ? measurement.value
      : measurement.uncertainty[edge]
  const costLow = bound(cost, 'low')
  const costHigh = bound(cost, 'high')
  const shareLow = bound(share, 'low')
  const shareHigh = bound(share, 'high')
  if (
    costLow === null ||
    costHigh === null ||
    shareLow === null ||
    shareHigh === null ||
    !(shareLow > 0) ||
    !(shareHigh > 0)
  ) {
    return { low: null, high: null }
  }
  return { low: Math.ceil(costLow / shareHigh), high: Math.ceil(costHigh / shareLow) }
}

/**
 * One payback entry per verdict, joined to its candidate arm by configuration digest, never by
 * position. A missing or duplicated digest fails closed as `arm_mismatch`. Late receipts settle
 * once in the budget fold, so a duplicate receipt never changes the one-time cost; a search with
 * any unknown operation has none. Manual or simulated evidence, baseline drift and failed
 * constraints block any positive recommendation.
 */
export function paybackEntriesOf(
  frozen: FrozenPlan,
  evidence: readonly TrialEvidence[],
  verdicts: readonly EvaluationVerdict[],
  oneTimeMicros: number | null,
  volume: number = PAYBACK_VOLUME,
  horizonMonths: number = PAYBACK_HORIZON_MONTHS,
  deliveryOf?: (arm: ExperimentArm) => DeliveryJoin | null
): PaybackEntry[] {
  const { plan } = frozen
  const successMetricId = plan.metrics.some(
    ({ definition }) => definition.id === 'hidden-tests-passed'
  )
    ? 'hidden-tests-passed'
    : null
  const costMetricId =
    plan.metrics.find(({ definition }) => definition.category === 'cost')?.definition.id ?? null
  const byDigest = new Map(
    plan.candidates.map((arm) => [configurationDigest(arm.candidate.configuration), arm])
  )
  const isAmbiguous = (digest: string): boolean =>
    plan.candidates.filter((arm) => configurationDigest(arm.candidate.configuration) === digest)
      .length !== 1
  const exactBaseline = armPaybackOf(evidence, plan.baseline.armId, successMetricId)
  return verdicts.map((verdict) => {
    const arm = byDigest.get(verdict.candidate.configurationDigest)
    const isMatched = arm !== undefined && !isAmbiguous(verdict.candidate.configurationDigest)
    const baselineRange = perSuccessRangeOf(verdict.baseline, costMetricId)
    const candidateRange = perSuccessRangeOf(verdict.candidate, costMetricId)
    const blockers = [
      ...(isMatched ? [] : ['arm_mismatch']),
      ...(verdict.origin !== 'launched' ? ['evidence_recorded'] : []),
      ...(verdict.nature !== 'measured' ? ['evidence_simulated'] : []),
      ...(verdict.reasons.some(({ code }) => code === 'runtime_drift') ? ['runtime_drift'] : []),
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
      armId: isMatched ? arm.armId : null,
      oneTimeMicros,
      baseline: {
        ...exactBaseline,
        perSuccessLowMicros: baselineRange.low,
        perSuccessHighMicros: baselineRange.high
      },
      candidate: {
        ...(isMatched
          ? armPaybackOf(evidence, arm.armId, successMetricId)
          : { perSuccessMicros: null, successes: null, trials: 0 }),
        perSuccessLowMicros: candidateRange.low,
        perSuccessHighMicros: candidateRange.high
      },
      blockers,
      currency: plan.limits.currency,
      volume,
      horizonMonths,
      delivery: isMatched ? (deliveryOf?.(arm) ?? null) : null
    })
  })
}
