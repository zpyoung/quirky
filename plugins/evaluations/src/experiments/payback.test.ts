import { describe, expect, it } from 'vitest'
import type { EvaluationMetric } from '../evidence/evidence-records'
import { decideExperiment } from './experiment-verdict'
import {
  correctRepair,
  fixtureArm,
  fixtureCases,
  fixtureResult,
  freezeFixture,
  runFixture,
  scored,
  trialCost
} from './experiment-fixtures'
import {
  armPaybackOf,
  computePayback,
  paybackEntriesOf,
  rankPayback,
  type PaybackEntry,
  type PaybackInput
} from './payback'
import { foldTrialLedger, trialEvidence } from './trial-ledger'
import { finalOperationSpends } from '../search/search-spend'
import type { DeliveryArm, DeliveryJoin } from './payback-delivery'
import type { TrialEvidence } from './trial-result'
import { buildTrialSchedule } from './trial-schedule'

const arm = (perSuccessMicros: number | null, successes: number | null = 10) => ({
  perSuccessMicros,
  successes,
  trials: successes ?? 0
})

const deliveryArm = (
  state: DeliveryArm['state'],
  perSuccessMicros: number | null,
  currency: string | null = 'USD'
): DeliveryArm => ({
  definitionKey: 'feature@1:a',
  state,
  perSuccessMicros,
  currency,
  successes: perSuccessMicros === null ? 0 : 10,
  issues: 10,
  unresolved: 0,
  missingCharges: 0,
  excludedIssues: 0
})

const completeDelivery = (baseline = 3_200_000, candidate = 2_400_000): DeliveryJoin => ({
  baseline: deliveryArm('complete', baseline),
  candidate: deliveryArm('complete', candidate),
  windowDays: 7,
  projectKey: 'project:shop',
  taskClass: 'review',
  risk: 'low'
})
const base: PaybackInput = {
  experimentId: 'exp-1',
  verdictId: 'verdict_1',
  candidateDigest: 'a'.repeat(64),
  armId: 'candidate',
  oneTimeMicros: 40_000_000,
  baseline: arm(3_200_000),
  candidate: arm(2_400_000),
  blockers: [],
  currency: 'USD',
  volume: 1_000,
  delivery: completeDelivery()
}

const codes = (entry: PaybackEntry) => entry.reasons.map(({ code }) => code)

describe('computePayback', () => {
  it('breaks even at 50 completions and nets $760 at 1,000', () => {
    const entry = computePayback(base)
    expect(entry.isEligible).toBe(true)
    expect(entry.unitSavingsMicros).toBe(800_000)
    expect(entry.paybackCompletions).toBe(50)
    expect(entry.projectedNetMicros).toBe(760_000_000)
  })

  it('never calls unknown costs free', () => {
    const entry = computePayback({ ...base, candidate: arm(null) })
    expect(entry.isEligible).toBe(false)
    expect(entry.paybackCompletions).toBeNull()
    expect(codes(entry)).toContain('candidate_cost_unknown')
  })

  it('stays ineligible with no successes, mismatched currency, or equal costs', () => {
    expect(codes(computePayback({ ...base, candidate: arm(2_400_000, 0) }))).toContain(
      'no_successes'
    )
    expect(codes(computePayback({ ...base, currency: 'EUR' }))).toContain('currency_mismatch')
    const equal = computePayback({ ...base, candidate: arm(3_200_000) })
    expect(codes(equal)).toContain('no_positive_savings')
    expect(equal.paybackCompletions).toBeNull()
  })

  it('keeps a cheaper candidate with a critical regression out of the ranking', () => {
    const entry = computePayback({ ...base, blockers: ['critical_regression'] })
    expect(entry.isEligible).toBe(false)
    expect(codes(entry)).toContain('critical_regression')
    expect(rankPayback([entry, computePayback(base)])[0].isEligible).toBe(true)
  })

  it('rank orders by projected net without changing eligibility', () => {
    const cheap = computePayback({
      ...base,
      experimentId: 'exp-2',
      candidate: arm(3_000_000),
      oneTimeMicros: 1_000_000
    })
    const ranked = rankPayback([cheap, computePayback(base)])
    expect(ranked.map(({ experimentId }) => experimentId)).toEqual(['exp-1', 'exp-2'])
    expect(ranked.every(({ isEligible }) => isEligible)).toBe(true)
    const reversed = rankPayback([computePayback(base), cheap])
    expect(reversed.map(({ experimentId }) => experimentId)).toEqual(['exp-1', 'exp-2'])
  })
})

describe('authoritative delivery', () => {
  it('shows realized $800 gross and $760 net at 1,000, apart from the offline estimate', () => {
    const entry = computePayback(base)
    expect(entry.savingsBasis).toBe('offline-estimate')
    expect(entry.realizedUnitSavingsMicros).toBe(800_000)
    expect(entry.realizedPaybackCompletions).toBe(50)
    expect(entry.realizedGrossSavingsMicros).toBe(800_000_000)
    expect(entry.realizedProjectedNetMicros).toBe(760_000_000)
    expect(entry.delivery?.windowDays).toBe(7)
  })

  it('keeps the offline calculation visible but claims nothing while delivery is absent', () => {
    const entry = computePayback({ ...base, delivery: null })
    expect(entry.isEligible).toBe(false)
    expect(codes(entry)).toContain('delivery_unknown')
    expect(entry.paybackCompletions).toBe(50)
    expect(entry.realizedUnitSavingsMicros).toBeNull()
    expect(entry.realizedProjectedNetMicros).toBeNull()
  })

  it('blocks partial, ambiguous, foreign-currency and success-free delivery', () => {
    const partial = computePayback({
      ...base,
      delivery: { ...completeDelivery(), candidate: deliveryArm('partial', 2_400_000) }
    })
    expect(partial.isEligible).toBe(false)
    expect(codes(partial)).toContain('delivery_partial')
    expect(partial.realizedUnitSavingsMicros).toBeNull()

    const ambiguous = computePayback({
      ...base,
      delivery: { ...completeDelivery(), baseline: deliveryArm('ambiguous', 3_200_000) }
    })
    expect(codes(ambiguous)).toContain('delivery_ambiguous')

    const foreign = computePayback({
      ...base,
      delivery: {
        ...completeDelivery(),
        candidate: deliveryArm('currency-mismatch', null, 'EUR')
      }
    })
    expect(codes(foreign)).toContain('currency_mismatch')

    const empty = computePayback({
      ...base,
      delivery: { ...completeDelivery(), candidate: deliveryArm('no-success', null, null) }
    })
    expect(codes(empty)).toContain('no_successes')
  })

  it('claims no realized saving at equal delivery costs, and none on drift', () => {
    const equal = computePayback({ ...base, delivery: completeDelivery(3_200_000, 3_200_000) })
    expect(equal.isEligible).toBe(false)
    expect(codes(equal)).toContain('no_positive_savings')
    expect(equal.realizedPaybackCompletions).toBeNull()
    expect(equal.realizedGrossSavingsMicros).toBe(0)
    expect(equal.realizedProjectedNetMicros).toBe(-40_000_000)

    const drifted = computePayback({ ...base, blockers: ['runtime_drift'] })
    expect(drifted.isEligible).toBe(false)
    expect(codes(drifted)).toContain('runtime_drift')
  })

  it('ranks by the conservative figure when offline and realized orders oppose', () => {
    const offlineWinner = computePayback({
      ...base,
      experimentId: 'exp-a',
      delivery: completeDelivery(3_200_000, 3_100_000)
    })
    const realizedWinner = computePayback({
      ...base,
      experimentId: 'exp-b',
      candidate: arm(3_000_000),
      oneTimeMicros: 1_000_000,
      delivery: completeDelivery(3_200_000, 2_400_000)
    })
    expect(offlineWinner.projectedNetMicros).toBeGreaterThan(realizedWinner.projectedNetMicros ?? 0)
    expect(offlineWinner.conservativeProjectedNetMicros).toBe(60_000_000)
    expect(offlineWinner.conservativePaybackCompletions).toBe(400)
    expect(realizedWinner.conservativeProjectedNetMicros).toBe(199_000_000)
    expect(
      rankPayback([offlineWinner, realizedWinner]).map(({ experimentId }) => experimentId)
    ).toEqual(['exp-b', 'exp-a'])
  })

  it('settles in a non-USD currency when both bases use it', () => {
    const entry = computePayback({
      ...base,
      currency: 'EUR',
      delivery: {
        ...completeDelivery(),
        baseline: deliveryArm('complete', 3_200_000, 'EUR'),
        candidate: deliveryArm('complete', 2_400_000, 'EUR')
      }
    })
    expect(entry.isEligible).toBe(true)
    expect(entry.realizedUnitSavingsMicros).toBe(800_000)
  })

  it('claims nothing when the projected product leaves the safe integer range', () => {
    const entry = computePayback({
      ...base,
      volume: 1_000_000,
      baseline: arm(9_000_000_000_000),
      candidate: arm(1_000),
      delivery: completeDelivery(9_000_000_000_000, 1_000)
    })
    expect(entry.isEligible).toBe(false)
    expect(codes(entry)).toContain('effect_uncertain')
    expect(entry.projectedNetMicros).toBeNull()
    expect(entry.conservativeProjectedNetMicros).toBeNull()
    expect(entry.realizedGrossSavingsMicros).toBeNull()
  })
  it('claims nothing from a one-time cost outside the safe integer range', () => {
    const entry = computePayback({ ...base, oneTimeMicros: Number.MAX_SAFE_INTEGER + 2 })
    expect(entry.isEligible).toBe(false)
    expect(codes(entry)).toContain('one_time_unknown')
    expect(entry.projectedNetMicros).toBeNull()
    expect(entry.conservativeProjectedNetMicros).toBeNull()
    expect(entry.realizedProjectedNetMicros).toBeNull()
  })
  it('still requires the offline range to save when delivery saves', () => {
    const entry = computePayback({
      ...base,
      baseline: {
        ...arm(3_200_000),
        perSuccessLowMicros: 2_000_000,
        perSuccessHighMicros: 4_000_000
      },
      candidate: {
        ...arm(2_400_000),
        perSuccessLowMicros: 2_300_000,
        perSuccessHighMicros: 5_000_000
      }
    })
    expect(entry.isEligible).toBe(false)
    expect(codes(entry)).toContain('effect_uncertain')
    expect(entry.realizedUnitSavingsMicros).toBe(800_000)
  })
})
const improves = (trial: { armId: string }) => scored(trial.armId === 'candidate' ? 1 : 0)

describe('uncertainty', () => {
  it('never recommends on a range that crosses zero or cannot be read', () => {
    const crossing = computePayback({
      ...base,
      baseline: {
        ...arm(3_200_000),
        perSuccessLowMicros: 2_000_000,
        perSuccessHighMicros: 4_000_000
      },
      candidate: {
        ...arm(2_400_000),
        perSuccessLowMicros: 2_300_000,
        perSuccessHighMicros: 5_000_000
      }
    })
    expect(crossing.isEligible).toBe(false)
    expect(crossing.paybackCompletions).toBeNull()
    expect(codes(crossing)).toContain('effect_uncertain')

    const unreadable = computePayback({
      ...base,
      candidate: { ...arm(2_400_000), perSuccessLowMicros: null, perSuccessHighMicros: null }
    })
    expect(unreadable.isEligible).toBe(false)
    expect(codes(unreadable)).toContain('effect_uncertain')
  })

  it('pays back on the conservative bound when the whole range saves', () => {
    const entry = computePayback({
      ...base,
      baseline: {
        ...arm(3_200_000),
        perSuccessLowMicros: 3_000_000,
        perSuccessHighMicros: 3_400_000
      },
      candidate: {
        ...arm(2_400_000),
        perSuccessLowMicros: 2_200_000,
        perSuccessHighMicros: 2_600_000
      }
    })
    expect(entry.isEligible).toBe(true)
    expect(entry.unitSavingsLowMicros).toBe(400_000)
    expect(entry.paybackCompletions).toBe(100)
    expect(entry.projectedNetMicros).toBe(360_000_000)
  })

  it('reads the same after a late duplicate delivery of the same input', () => {
    expect(computePayback(base)).toEqual(computePayback(base))
  })
})

describe('armPaybackOf', () => {
  it('charges zero-duration work and counts only hidden-tests passes as verified', () => {
    const frozen = freezeFixture()
    const schedule = buildTrialSchedule(frozen).filter(({ armId }) => armId === 'candidate')
    const evidence: TrialEvidence[] = schedule.map((trial) => ({
      trial,
      result: fixtureResult(frozen, trial, {
        measurements: { 'hidden-tests-passed': { value: 1, quality: 'reported' as const } }
      }),
      reasons: [],
      usage: { costMicros: 100, costQuality: 'reported' as const, elapsedMs: 0 }
    }))
    // A charged trial with no result and no recorded duration still spent money.
    evidence.push({
      trial: schedule[0],
      result: null,
      reasons: [],
      usage: { costMicros: 50, costQuality: 'reported' as const, elapsedMs: 0 }
    })
    const arm = armPaybackOf(evidence, 'candidate', 'hidden-tests-passed')
    expect(arm.successes).toBe(schedule.length)
    expect(arm.perSuccessMicros).toBe(Math.ceil((schedule.length * 100 + 50) / schedule.length))
    expect(armPaybackOf(evidence, 'candidate', null).successes).toBeNull()
  })

  it('reads no check charge as known and an unsettled check charge as unknown', () => {
    const frozen = freezeFixture()
    const ledger = runFixture(frozen, improves)
    expect(finalOperationSpends(ledger.budget)).not.toBeNull()
    const [trial] = buildTrialSchedule(frozen)
    const checked = foldTrialLedger(frozen, ledger, {
      type: 'reserve-check',
      checkId: 'check-1',
      operationId: trial.operationId,
      bound: { costMicros: 1, activeMs: 50 },
      now: 2
    })
    expect(checked.outcome.ok).toBe(true)
    expect(finalOperationSpends(checked.ledger.budget)).toBeNull()
  })
})

describe('paybackEntriesOf', () => {
  it('stays unranked while the one-time cost is unknown or the plan has no verified metric', () => {
    const frozen = freezeFixture()
    const ledger = runFixture(frozen, improves)
    const verdicts = decideExperiment({
      frozen,
      ledger,
      evaluator: { kind: 'plugin', id: 'evaluator' },
      decidedAt: 10
    })
    const entries = paybackEntriesOf(frozen, trialEvidence(frozen, ledger), verdicts, null)
    expect(entries).toHaveLength(1)
    expect(entries[0].candidate.successes).toBeNull()
    expect(codes(entries[0])).toContain('one_time_unknown')
    expect(codes(entries[0])).toContain('successes_unknown')
    expect(entries[0].isEligible).toBe(false)
  })

  it('joins verdicts to arms by digest, in any order, and fails closed on a mismatch', () => {
    const frozen = freezeFixture({
      candidates: [fixtureArm('candidate'), fixtureArm('other')],
      cases: fixtureCases(3)
    })
    const ledger = runFixture(frozen, improves)
    const verdicts = decideExperiment({
      frozen,
      ledger,
      evaluator: { kind: 'plugin', id: 'evaluator' },
      decidedAt: 10
    })
    const evidence = trialEvidence(frozen, ledger)
    const reversed = paybackEntriesOf(frozen, evidence, verdicts.toReversed(), 40_000_000)
    expect(reversed.map(({ armId }) => armId)).toEqual(['other', 'candidate'])

    const mismatched = {
      ...verdicts[0],
      candidate: { ...verdicts[0].candidate, configurationDigest: 'f'.repeat(64) }
    }
    const [entry] = paybackEntriesOf(frozen, evidence, [mismatched], 40_000_000)
    expect(entry.armId).toBeNull()
    expect(entry.isEligible).toBe(false)
    expect(entry.paybackCompletions).toBeNull()
    expect(codes(entry)).toContain('arm_mismatch')
  })

  it('never ranks scripted history as measured, however good its numbers look', () => {
    const frozen = freezeFixture()
    const ledger = runFixture(frozen, improves)
    const verdicts = decideExperiment({
      frozen,
      ledger,
      evaluator: { kind: 'plugin', id: 'evaluator' },
      decidedAt: 10
    })
    const [entry] = paybackEntriesOf(frozen, trialEvidence(frozen, ledger), verdicts, 40_000_000)
    expect(entry.isEligible).toBe(false)
    expect(codes(entry)).toContain('evidence_simulated')
  })

  /**
   * One coherent controlled plan evaluated by one ledger: measured nature, primary
   * verified-correct, observed cost and the explicit hidden-tests-passed definition payback
   * requires. The verdict comes from decideExperiment itself (trialOrigin proving launched
   * trials); corrected evidence is trialEvidence of that same ledger.
   */
  function measuredPaybackFixture(cases = fixtureCases(3)) {
    const hiddenTestsPassed: EvaluationMetric = {
      id: 'hidden-tests-passed',
      unit: 'share',
      direction: 'maximize',
      tolerance: 0,
      limit: null,
      category: 'quality',
      range: { min: 0, max: 1 }
    }
    const frozen = freezeFixture({
      nature: 'measured',
      cases,
      metrics: [
        { definition: correctRepair, role: 'primary', caseKinds: null, failureValue: 0 },
        { definition: trialCost, role: 'observed', caseKinds: null, failureValue: null },
        { definition: hiddenTestsPassed, role: 'observed', caseKinds: null, failureValue: 0 }
      ]
    })
    // One cost source for both the reported cost measurement and the usage event, so the two
    // can never drift: candidate 150 against baseline 900 under the 1000 cap leaves a wide
    // realistic margin that survives the betting intervals at forty units.
    const costOf = (trial: { armId: string }): number => (trial.armId === 'candidate' ? 150 : 900)
    const measuredScore = (trial: { armId: string; caseId: string }) => {
      const verified = trial.armId === 'candidate' || trial.caseId === 'defect-1' ? 1 : 0
      return {
        measurements: {
          'verified-correct': { value: verified, quality: 'reported' as const },
          'hidden-tests-passed': { value: 1, quality: 'reported' as const },
          cost: { value: costOf(trial), quality: 'reported' as const }
        }
      }
    }
    const ledger = runFixture(frozen, measuredScore, costOf)
    const [verdict] = decideExperiment({
      frozen,
      ledger,
      evaluator: { kind: 'plugin', id: 'evaluator' },
      decidedAt: 10,
      trialOrigin: () => 'launched'
    })
    return { frozen, verdict, corrected: trialEvidence(frozen, ledger) }
  }
  it('qualifies a launched measured verdict on a corrected ledger, charged once', () => {
    // Forty independent units: at three units the betting intervals are too wide to separate
    // even constant 150/200 costs, so genuine qualification needs a cohort of this size.
    const { frozen, verdict, corrected } = measuredPaybackFixture(fixtureCases(40))
    // While the late reading is only an estimate, nobody can name a per-success cost.
    const estimated = corrected.map((entry) => ({
      ...entry,
      usage: { ...entry.usage, costQuality: 'estimated' as const }
    }))
    expect(armPaybackOf(estimated, 'candidate', 'hidden-tests-passed').perSuccessMicros).toBeNull()
    const candidateArm = armPaybackOf(corrected, 'candidate', 'hidden-tests-passed')
    expect(candidateArm.perSuccessMicros).toBe(150)
    // The same correction delivered again changes nothing: charged once, never twice.
    expect(armPaybackOf(corrected, 'candidate', 'hidden-tests-passed')).toEqual(candidateArm)
    const [entry] = paybackEntriesOf(frozen, corrected, [verdict], 1_000, 1_000, 12, () =>
      completeDelivery(900, 150)
    )
    expect(entry.isEligible).toBe(true)
    expect(codes(entry)).toEqual([])
    // Independent expectations, not echoes of entry fields: the point saving is exactly the
    // 900-vs-150 margin, the conservative saving is positive but strictly below it, payback
    // needs at least the nominal completion count, and the projection lands strictly below
    // the nominal point net. Consistency with the entry's own fields is asserted last.
    expect(entry.unitSavingsMicros).toBe(750)
    expect(entry.unitSavingsLowMicros).not.toBeNull()
    expect(entry.unitSavingsLowMicros ?? 0).toBeGreaterThan(0)
    expect(entry.unitSavingsLowMicros ?? 750).toBeLessThan(750)
    expect(entry.paybackCompletions).not.toBeNull()
    expect(Number.isFinite(entry.paybackCompletions)).toBe(true)
    expect(entry.paybackCompletions ?? 0).toBeGreaterThanOrEqual(Math.ceil(1_000 / 750))
    expect(entry.projectedNetMicros ?? 749_000).toBeLessThan(749_000)
    expect(entry.paybackCompletions).toBe(
      Math.ceil((entry.oneTimeMicros ?? 0) / (entry.unitSavingsLowMicros ?? 1))
    )
    expect(entry.projectedNetMicros).toBe(
      entry.volume * (entry.unitSavingsLowMicros ?? 0) - (entry.oneTimeMicros ?? 0)
    )
    const [twin] = paybackEntriesOf(
      frozen,
      corrected,
      [{ ...verdict, id: 'verdict-simulated', nature: 'simulated' as const }],
      1_000
    )
    expect(twin.isEligible).toBe(false)
    expect(codes(twin)).toContain('evidence_simulated')
    const duplicated = paybackEntriesOf(frozen, corrected, [verdict, verdict], 1_000)
    expect(duplicated[1]).toEqual(duplicated[0])
  })

  it('refuses a measured verdict whose three-unit sample cannot separate the costs', () => {
    const { frozen, verdict, corrected } = measuredPaybackFixture()
    const [entry] = paybackEntriesOf(frozen, corrected, [verdict], 1_000, 1_000, 12, () =>
      completeDelivery(900, 150)
    )
    expect(entry.isEligible).toBe(false)
    expect(codes(entry)).toContain('effect_uncertain')
    expect(entry.paybackCompletions).toBeNull()
  })
})
