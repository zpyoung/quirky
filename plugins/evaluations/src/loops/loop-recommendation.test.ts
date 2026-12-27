import { expect, it } from 'vitest'
import type { Actor } from '../evidence/evidence-records'
import type { JudgedLoop, LoopOutcome } from './loop-outcomes'
import { judgedLoop } from './loop-scenario.fixture'
import type { LoopSummary } from './loop-record'
import {
  loopRecommendationSchema,
  recommendLoopPolicy,
  revalidateLoopRecommendation,
  type LoopConditions,
  type LoopRecommendationInput
} from './loop-recommendation'

const FAILED: LoopOutcome = { state: 'failed', from: 'issue', reason: 'reverted' }
const UNKNOWN: LoopOutcome = { state: 'unknown', from: 'loop', reason: 'issue_not_linked' }
const OWNER: Actor = { kind: 'user', id: 'owner' }
const CONDITIONS: LoopConditions = {
  objective: 'complete',
  agent: 'claude',
  model: 'model-a',
  judge: null,
  taskClass: 'bug-fix',
  risk: 'low'
}

type Change = (before: LoopSummary) => LoopSummary
const withPolicy =
  (changes: Partial<LoopSummary['policy']>): Change =>
  (before) => ({ ...before, policy: { ...before.policy, ...changes } })
const continues = withPolicy({ sessionPolicy: 'continue' })

const many = (
  count: number,
  name: string,
  changes: Partial<Omit<JudgedLoop, 'summary'>> = {},
  summary?: Change
): JudgedLoop[] =>
  Array.from({ length: count }, (_, index) =>
    judgedLoop(`${name}-${index}`, { issueId: `SHOP-${name}-${index}`, ...changes }, summary)
  )

const qualifiedLoops = (): JudgedLoop[] => [
  ...many(20, 'fresh'),
  ...many(20, 'same', { outcome: FAILED }, continues)
]

const inputOf = (overrides: Partial<LoopRecommendationInput> = {}): LoopRecommendationInput => ({
  projectKey: 'project:shop',
  loops: qualifiedLoops(),
  conditions: CONDITIONS,
  requestedBy: OWNER,
  isHistoryComplete: true,
  withdrawnDigests: [],
  selectedPolicyDigest: null,
  now: Date.parse('2026-09-01T00:00:00.000Z'),
  ...overrides
})

const codesOf = (input: LoopRecommendationInput): string[] => {
  const result = recommendLoopPolicy(input)
  if (result.ok) {
    throw new Error('expected the recommendation to be refused')
  }
  return result.reasons.map(({ code }) => code)
}

const qualified = () => {
  const result = recommendLoopPolicy(inputOf())
  if (!result.ok) {
    throw new Error(`expected a qualification, got ${JSON.stringify(result.reasons)}`)
  }
  return result.recommendation
}

it('qualifies an inactive hypothesis only from a clear, complete cohort', () => {
  const recommendation = qualified()
  expect(recommendation).toMatchObject({
    kind: 'bounded-hypothesis',
    isActive: false,
    isRecommendationOnly: true,
    adoption: 'none',
    binding: { kind: 'unsupported', executable: false }
  })
  expect(recommendation.policy).toMatchObject({ sessionPolicy: 'fresh' })
  expect(recommendation.evidence).toMatchObject({
    loops: 20,
    confirmed: 20,
    failed: 0,
    unknown: 0,
    uncounted: 0,
    minimum: { loops: 20, knownShare: 0.8 }
  })
  expect(recommendation.alternatives).toMatchObject([
    { loops: 20, confirmed: 0, failed: 20, unknown: 0 }
  ])
  expect(recommendation.keptPolicyDigest).toBeNull()
  expect(loopRecommendationSchema.parse(recommendation)).toEqual(recommendation)
  // An "active" version of this record is not a record at all.
  expect(() => loopRecommendationSchema.parse({ ...recommendation, isActive: true })).toThrow()
  expect(() => loopRecommendationSchema.parse({ ...recommendation, adoption: 'adopted' })).toThrow()
})

it('refuses without an explicit owner request, whoever else asks', () => {
  expect(codesOf(inputOf({ requestedBy: null }))).toEqual(['loop_recommendation_not_requested'])
  expect(codesOf(inputOf({ requestedBy: { kind: 'agent', id: 'worker-1' } }))).toEqual([
    'loop_recommendation_not_requested'
  ])
})

it('refuses while sharing is off, revoked or the read is partial', () => {
  expect(codesOf(inputOf({ isHistoryComplete: false }))).toEqual(['loop_history_incomplete'])
})

it('refuses a cohort that is not fully recorded, family included', () => {
  expect(codesOf(inputOf({ conditions: { ...CONDITIONS, taskClass: null } }))).toEqual([
    'loop_cohort_incomplete'
  ])
  expect(codesOf(inputOf({ conditions: { ...CONDITIONS, model: null } }))).toEqual([
    'loop_cohort_incomplete'
  ])
})

it('refuses below the minimum and names the model it could not find', () => {
  const thin = [...many(19, 'fresh'), ...many(20, 'same', { outcome: FAILED }, continues)]
  expect(codesOf(inputOf({ loops: thin }))).toEqual(['loop_evidence_below_minimum'])
  expect(codesOf(inputOf({ conditions: { ...CONDITIONS, model: 'model-b' } }))).toEqual([
    'loop_cohort_not_found'
  ])
  const result = recommendLoopPolicy(inputOf({ conditions: { ...CONDITIONS, model: 'model-b' } }))
  expect(result.ok ? null : result.reasons[0]?.subject).toBe('bug-fix:low:model-b')
})

it('refuses a biased cohort whose unknowns could undo the gain', () => {
  const biased = [
    ...many(33, 'fresh'),
    ...many(7, 'dark', { outcome: UNKNOWN }),
    ...many(26, 'same', {}, continues),
    ...many(14, 'broken', { outcome: FAILED }, continues)
  ]
  expect(codesOf(inputOf({ loops: biased }))).toEqual(['loop_no_clear_difference'])
})

it('refuses a verified gain that a late regression followed', () => {
  const loops = [
    judgedLoop('fresh-late', { issueId: 'SHOP-late', laterProblem: true }),
    ...many(19, 'fresh'),
    ...many(20, 'same', { outcome: FAILED }, continues)
  ]
  expect(codesOf(inputOf({ loops }))).toEqual(['loop_late_regression'])
})

it('refuses loops that are not independent, and identities counted twice', () => {
  const shared = [
    ...many(20, 'fresh', { issueId: 'SHOP-1' }),
    ...many(20, 'same', { outcome: FAILED }, continues)
  ]
  expect(codesOf(inputOf({ loops: shared }))).toContain('loop_evidence_not_independent')
  const loops = qualifiedLoops()
  expect(codesOf(inputOf({ loops: [...loops, loops[0]] }))).toContain('loop_duplicate_identity')
})

it('refuses a withdrawn setup and keeps an explicit choice instead of overwriting it', () => {
  const recommendation = qualified()
  expect(codesOf(inputOf({ withdrawnDigests: [recommendation.policyDigest] }))).toEqual([
    'loop_policy_withdrawn'
  ])
  const other = 'f'.repeat(64)
  expect(codesOf(inputOf({ selectedPolicyDigest: other }))).toEqual([
    'loop_selection_already_chosen'
  ])
  const kept = recommendLoopPolicy(inputOf({ selectedPolicyDigest: recommendation.policyDigest }))
  expect(kept.ok).toBe(true)
  if (kept.ok) {
    expect(kept.recommendation.keptPolicyDigest).toBe(recommendation.policyDigest)
  }
})

it('leaves the loops it read exactly as they were', () => {
  const loops = qualifiedLoops()
  const before = loops.map(({ loopId }) => loopId)
  recommendLoopPolicy(inputOf({ loops }))
  expect(loops.map(({ loopId }) => loopId)).toEqual(before)
})

it('revalidates unchanged evidence and invalidates changed active loops', () => {
  const recommendation = qualified()
  const loops = qualifiedLoops()
  const standing = { isHistoryComplete: true, withdrawnDigests: [], selectedPolicyDigest: null }
  expect(revalidateLoopRecommendation(recommendation, { loops, ...standing })).toEqual({ ok: true })

  const opened: Change = (before) => ({ ...before, state: 'open' })
  const withOpen = [...loops, judgedLoop('fresh-open', { issueId: 'SHOP-open' }, opened)]
  const changed = revalidateLoopRecommendation(recommendation, { loops: withOpen, ...standing })
  expect(changed.ok).toBe(false)
  if (!changed.ok) {
    expect(changed.reasons.map(({ code }) => code)).toContain('loop_evidence_changed')
    expect(changed.fallbackDigest).toBeNull()
  }
})

it('invalidates after a policy change, a late regression, withdrawal or a new choice', () => {
  const recommendation = qualified()
  const loops = qualifiedLoops()
  const standing = { isHistoryComplete: true, withdrawnDigests: [], selectedPolicyDigest: null }

  const altered = loops.map((loop, index) =>
    index === 0 && loop.summary
      ? {
          ...loop,
          summary: { ...loop.summary, policy: { ...loop.summary.policy, pacing: 'interval' } }
        }
      : loop
  )
  const alteredStanding = revalidateLoopRecommendation(recommendation, {
    loops: altered,
    ...standing
  })
  expect(alteredStanding.ok).toBe(false)

  const regressed = loops.map((loop, index) =>
    index === 0 ? { ...loop, laterProblem: true } : loop
  )
  const regressedStanding = revalidateLoopRecommendation(recommendation, {
    loops: regressed,
    ...standing
  })
  expect(regressedStanding.ok ? [] : regressedStanding.reasons.map(({ code }) => code)).toContain(
    'loop_late_regression'
  )

  const withdrawn = revalidateLoopRecommendation(recommendation, {
    loops,
    ...standing,
    withdrawnDigests: [recommendation.policyDigest]
  })
  expect(withdrawn.ok ? [] : withdrawn.reasons.map(({ code }) => code)).toContain(
    'loop_policy_withdrawn'
  )

  const chosen = revalidateLoopRecommendation(recommendation, {
    loops,
    ...standing,
    selectedPolicyDigest: 'f'.repeat(64)
  })
  expect(chosen.ok ? [] : chosen.reasons.map(({ code }) => code)).toContain(
    'loop_selection_already_chosen'
  )
})
