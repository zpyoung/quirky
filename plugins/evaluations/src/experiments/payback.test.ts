import { describe, expect, it } from 'vitest'
import { configurationDigest } from '../evidence/evidence-records'
import { decideExperiment } from './experiment-verdict'
import {
  fixtureArm,
  fixtureCases,
  fixtureResult,
  freezeFixture,
  runFixture,
  scored
} from './experiment-fixtures'
import {
  armPaybackOf,
  computePayback,
  paybackEntriesOf,
  rankPayback,
  type PaybackEntry,
  type PaybackInput
} from './payback'
import { trialEvidence } from './trial-ledger'
import type { TrialEvidence } from './trial-result'
import { buildTrialSchedule } from './trial-schedule'

const arm = (perSuccessMicros: number | null, successes: number | null = 10) => ({
  perSuccessMicros,
  successes,
  trials: successes ?? 0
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
  volume: 1_000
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

  it('qualifies a launched measured verdict on a corrected ledger, charged once', () => {
    const frozen = freezeFixture({ nature: 'measured' })
    const schedule = buildTrialSchedule(frozen)
    const costOf = (armId: string): number => (armId === 'candidate' ? 150 : 200)
    const evidenceOf = (quality: 'estimated' | 'reported'): TrialEvidence[] =>
      schedule.map((trial) => ({
        trial,
        result: fixtureResult(frozen, trial, {
          measurements: { 'hidden-tests-passed': { value: 1, quality: 'reported' as const } }
        }),
        reasons: [],
        usage: { costMicros: costOf(trial.armId), costQuality: quality, elapsedMs: 1_000 }
      }))
    // While the late reading is only an estimate, nobody can name a per-success cost.
    expect(
      armPaybackOf(evidenceOf('estimated'), 'candidate', 'hidden-tests-passed').perSuccessMicros
    ).toBeNull()
    const corrected = evidenceOf('reported')
    const candidateArm = armPaybackOf(corrected, 'candidate', 'hidden-tests-passed')
    expect(candidateArm.perSuccessMicros).toBe(150)
    // The same correction delivered again changes nothing: charged once, never twice.
    expect(armPaybackOf(corrected, 'candidate', 'hidden-tests-passed')).toEqual(candidateArm)
    const measurement = (value: number) => ({
      value,
      unit: 'usd-micros',
      uncertainty: { low: value, high: value },
      samples: 3,
      reason: null,
      evidence: []
    })
    const share = {
      value: 1,
      unit: 'share',
      uncertainty: { low: 1, high: 1 },
      samples: 3,
      reason: null,
      evidence: []
    }
    const armResult = (digest: string, cost: number) => ({
      configurationDigest: digest,
      constraints: [{ id: 'permissions', status: 'passed' as const, reason: null }],
      measurements: { cost: measurement(cost), 'hidden-tests-passed': share }
    })
    // Genuine launch-bound qualification under a controlled stand-in: the plan is measured
    // and every counted trial proves launched through the trialOrigin seam, so the verdict's
    // nature and origin come from the decision itself, never from relabelling a simulated one.
    const [decided] = decideExperiment({
      frozen,
      ledger: runFixture(frozen, improves),
      evaluator: { kind: 'plugin', id: 'evaluator' },
      decidedAt: 10,
      trialOrigin: () => 'launched'
    })
    const verdict = {
      ...decided,
      id: 'verdict-measured',
      candidate: armResult(
        configurationDigest(frozen.plan.candidates[0].candidate.configuration),
        150
      ),
      baseline: armResult(configurationDigest(frozen.plan.baseline.candidate.configuration), 200)
    }
    const [entry] = paybackEntriesOf(frozen, corrected, [verdict], 1_000)
    expect(entry).toMatchObject({
      isEligible: true,
      paybackCompletions: 20,
      projectedNetMicros: 49_000,
      oneTimeMicros: 1_000
    })
    expect(codes(entry)).toEqual([])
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
})
