import { describe, expect, it } from 'vitest'
import { decideExperiment } from './experiment-verdict'
import { freezeFixture, runFixture, scored } from './experiment-fixtures'
import {
  computePayback,
  paybackEntriesOf,
  rankPayback,
  type PaybackEntry,
  type PaybackInput
} from './payback'
import { trialEvidence } from './trial-ledger'

const arm = (perSuccessMicros: number | null, successes: number | null = 10) => ({
  perSuccessMicros,
  successes,
  trials: successes ?? 0
})

const base: PaybackInput = {
  experimentId: 'exp-1',
  verdictId: 'verdict_1',
  candidateDigest: 'a'.repeat(64),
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

describe('paybackEntriesOf', () => {
  it('reads arms from paired evidence and stays unranked while the one-time cost is unknown', () => {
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
    expect(entries[0].candidate.successes).toBeGreaterThan(0)
    expect(codes(entries[0])).toContain('one_time_unknown')
    expect(entries[0].isEligible).toBe(false)
  })
})
