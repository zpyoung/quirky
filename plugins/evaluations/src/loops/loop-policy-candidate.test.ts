import { expect, it } from 'vitest'
import type { Actor } from '../evidence/evidence-records'
import type { JudgedLoop, LoopOutcome } from './loop-outcomes'
import { judgedLoop } from './loop-scenario.fixture'
import type { LoopSummary } from './loop-record'
import {
  loopRecommendationScope,
  recommendLoopPolicy,
  type LoopConditions
} from './loop-recommendation'
import {
  buildLoopPolicyCandidate,
  loopPolicyCandidateDigest,
  loopPolicyCandidateSchema,
  loopShadowEvidenceSchema,
  qualifyLoopShadow,
  type LoopCandidateBuildInput,
  type LoopDatasetFreeze,
  type LoopShadowEvidence
} from './loop-policy-candidate'

const FAILED: LoopOutcome = { state: 'failed', from: 'issue', reason: 'reverted' }
const OWNER: Actor = { kind: 'user', id: 'owner' }
const EVALUATOR: Actor = { kind: 'user', id: 'evaluator-1' }
const AGENT: Actor = { kind: 'agent', id: 'worker-1' }
const FAMILY_DIGEST = 'a'.repeat(64)
const RULE_DIGEST = 'b'.repeat(64)
const NOW = Date.parse('2026-09-01T00:00:00.000Z')
const DAY = 86_400_000
const CONDITIONS: LoopConditions = {
  objective: 'complete',
  agent: 'claude',
  model: 'model-a',
  judge: null,
  taskClass: 'bug-fix',
  risk: 'low'
}
const LIMITS: LoopCandidateBuildInput['limits'] = {
  currency: 'USD',
  costMicros: 5_000_000,
  activeMs: 3_600_000,
  trialTimeoutMs: 1_800_000,
  maximumRepairs: 0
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

const familyMapFor = (loops: readonly JudgedLoop[]): Map<string, string> =>
  new Map(
    loops.flatMap((loop) => {
      const identity = loop.link?.issueKey ?? loop.issueId
      return identity === null ? [] : [[identity, `family-${identity}`]]
    })
  )

const recommendationOf = (loops: readonly JudgedLoop[]) => {
  const result = recommendLoopPolicy({
    projectKey: 'project:shop',
    loops,
    conditions: CONDITIONS,
    requestedBy: OWNER,
    isHistoryComplete: true,
    familyOf: familyMapFor(loops),
    familyDigest: FAMILY_DIGEST,
    ruleDigest: RULE_DIGEST,
    withdrawnScopes: [],
    selectedPolicyDigest: null,
    now: NOW
  })
  if (!result.ok) {
    throw new Error(`expected a hypothesis, got ${JSON.stringify(result.reasons)}`)
  }
  return result.recommendation
}

/** Synthetic freeze only: these cases were never run and measure nothing. */
const freezeOf = (overrides: Partial<LoopDatasetFreeze> = {}): LoopDatasetFreeze => ({
  freezeId: 'freeze-synthetic-1',
  number: 1,
  members: [
    { caseKey: 'case-a', revision: 1, digest: 'c'.repeat(64), partition: 'holdout' },
    { caseKey: 'case-b', revision: 1, digest: 'd'.repeat(64), partition: 'holdout' },
    { caseKey: 'case-c', revision: 2, digest: 'e'.repeat(64), partition: 'validation' }
  ],
  shortfalls: [],
  ...overrides
})

const inputOf = (
  loops: readonly JudgedLoop[],
  overrides: Partial<LoopCandidateBuildInput> = {}
): LoopCandidateBuildInput => {
  const recommendation = overrides.recommendation ?? recommendationOf(loops)
  const [baseline] = recommendation.alternatives
  if (!baseline) {
    throw new Error('expected a qualified alternative to pin as baseline')
  }
  return {
    projectKey: 'project:shop',
    recommendation,
    baselinePolicyDigest: baseline.policyDigest,
    freeze: freezeOf(),
    partition: 'holdout',
    scoring: { id: 'outcome-rule', revision: 1, digest: RULE_DIGEST },
    limits: LIMITS,
    minimumUnits: 2,
    criticalConstraints: ['hidden-tests'],
    author: OWNER,
    reviewer: { actor: OWNER, decisionId: 'owner-review-1', decidedAt: NOW, expiresAt: NOW + DAY },
    now: NOW,
    loops,
    isHistoryComplete: true,
    familyOf: familyMapFor(loops),
    familyDigest: FAMILY_DIGEST,
    ruleDigest: RULE_DIGEST,
    withdrawnScopes: [],
    selectedPolicyDigest: null,
    ...overrides
  }
}

const builtOf = (overrides: Partial<LoopCandidateBuildInput> = {}) => {
  const loops = overrides.loops ?? qualifiedLoops()
  const result = buildLoopPolicyCandidate(inputOf(loops, overrides))
  if (!result.ok) {
    throw new Error(`expected a candidate, got ${JSON.stringify(result.reasons)}`)
  }
  return result.candidate
}

const codesOf = (overrides: Partial<LoopCandidateBuildInput> = {}): string[] => {
  const loops = overrides.loops ?? qualifiedLoops()
  const result = buildLoopPolicyCandidate(inputOf(loops, overrides))
  if (result.ok) {
    throw new Error('expected the candidate build to be refused')
  }
  return result.reasons.map(({ code }) => code)
}

const evidenceOf = (
  candidateDigest: string,
  baselinePolicyDigest: string,
  overrides: Partial<LoopShadowEvidence> = {}
): LoopShadowEvidence =>
  loopShadowEvidenceSchema.parse({
    version: 1,
    id: 'shadow-evidence-1',
    candidateDigest,
    baselinePolicyDigest,
    scoringDigest: RULE_DIGEST,
    datasetDigest: 'f'.repeat(64),
    partition: 'holdout',
    nature: 'measured',
    origin: 'launched',
    evaluator: EVALUATOR,
    providersDigest: 'd'.repeat(64),
    coverageUnits: 3,
    constraints: [{ id: 'hidden-tests', status: 'passed' }],
    evidenceIds: ['evidence-1'],
    decidedAt: NOW,
    ...overrides
  })

it('pins an inactive native candidate to baseline, freeze, cohort and shared limits', () => {
  const loops = qualifiedLoops()
  const candidate = builtOf({ loops })
  const recommendation = recommendationOf(loops)
  const [baseline] = recommendation.alternatives
  expect(candidate).toMatchObject({
    kind: 'native-loop-policy-candidate',
    isActive: false,
    adoption: 'none',
    binding: { kind: 'native-loop-policy', executable: false, livePromotion: 'none' },
    policyDigest: recommendation.policyDigest,
    baselinePolicyDigest: baseline?.policyDigest,
    arms: {
      baseline: { armId: 'baseline', policyDigest: baseline?.policyDigest },
      candidate: { armId: 'candidate', policyDigest: recommendation.policyDigest }
    },
    cohort: { projectKey: 'project:shop', taskClass: 'bug-fix', risk: 'low' },
    dataset: { freezeId: 'freeze-synthetic-1', revision: 1, partition: 'holdout' },
    isExploratory: false,
    recommendation: {
      evidenceDigest: recommendation.evidence.digest,
      familyDigest: FAMILY_DIGEST,
      ruleDigest: RULE_DIGEST
    }
  })
  expect(candidate.cases.map(({ caseKey }) => caseKey)).toEqual(['case-a', 'case-b'])
  expect(candidate.limits).toEqual(LIMITS)
  expect(loopPolicyCandidateSchema.parse(candidate)).toEqual(candidate)
  expect(() => loopPolicyCandidateSchema.parse({ ...candidate, isActive: true })).toThrow()
  expect(() =>
    loopPolicyCandidateSchema.parse({
      ...candidate,
      binding: { kind: 'pipeline-candidate', executable: true, livePromotion: 'trial' }
    })
  ).toThrow()
  expect(loopPolicyCandidateDigest(candidate)).toMatch(/^[0-9a-f]{64}$/)
  expect(loopPolicyCandidateDigest(builtOf({ loops }))).toBe(loopPolicyCandidateDigest(candidate))
})

it('refuses a candidate nobody owner-requested or owner-reviewed', () => {
  expect(codesOf({ author: AGENT })).toContain('loop_candidate_not_owner_requested')
  expect(codesOf({ author: { kind: 'user', id: 'someone-else' } })).toContain(
    'loop_candidate_not_owner_requested'
  )
  expect(
    codesOf({
      reviewer: { actor: EVALUATOR, decisionId: 'r1', decidedAt: NOW, expiresAt: NOW + DAY }
    })
  ).toContain('loop_candidate_reviewer_not_owner')
  expect(
    codesOf({
      reviewer: { actor: OWNER, decisionId: 'r2', decidedAt: NOW, expiresAt: NOW - 1 }
    })
  ).toContain('loop_candidate_approval_expired')
})

it('refuses an unpinned, self or unsourced baseline', () => {
  const loops = qualifiedLoops()
  const recommendation = recommendationOf(loops)
  expect(codesOf({ loops, baselinePolicyDigest: recommendation.policyDigest })).toContain(
    'loop_candidate_baseline_is_candidate'
  )
  expect(codesOf({ loops, baselinePolicyDigest: '9'.repeat(64) })).toContain(
    'loop_candidate_baseline_unknown'
  )
  expect(
    codesOf({
      loops,
      selectedPolicyDigest: recommendation.alternatives[0]?.policyDigest ?? null,
      baselinePolicyDigest: recommendation.policyDigest
    })
  ).toContain('loop_selection_already_chosen')
})

it('refuses drift, withdrawal and a changed scoring rule', () => {
  const loops = qualifiedLoops()
  const recommendation = recommendationOf(loops)
  expect(
    codesOf({ loops: loops.slice(1), recommendation, familyOf: familyMapFor(loops) })
  ).toContain('loop_evidence_changed')
  expect(
    codesOf({
      loops,
      recommendation,
      withdrawnScopes: [
        loopRecommendationScope(recommendation.conditions, recommendation.policyDigest)
      ]
    })
  ).toContain('loop_policy_withdrawn')
  expect(codesOf({ loops, recommendation, ruleDigest: '8'.repeat(64) })).toContain(
    'loop_rule_changed'
  )
  expect(
    codesOf({
      loops,
      recommendation,
      scoring: { id: 'outcome-rule', revision: 2, digest: '8'.repeat(64) }
    })
  ).toContain('loop_candidate_scoring_changed')
  expect(codesOf({ loops, recommendation, scoring: null })).toContain(
    'loop_candidate_scoring_unknown'
  )
})

it('refuses an exploratory or empty holdout and duplicate cases', () => {
  expect(
    codesOf({
      freeze: freezeOf({ shortfalls: [{ partition: 'holdout', reason: 'too_few_cases' }] })
    })
  ).toContain('loop_candidate_partition_exploratory')
  expect(codesOf({ freeze: freezeOf({ members: [] }) })).toContain('loop_candidate_partition_empty')
  expect(
    codesOf({
      freeze: freezeOf({
        members: [
          { caseKey: 'case-a', revision: 1, digest: 'c'.repeat(64), partition: 'holdout' },
          { caseKey: 'case-a', revision: 1, digest: 'c'.repeat(64), partition: 'holdout' }
        ]
      })
    })
  ).toContain('loop_candidate_case_duplicate')
  const validation = builtOf({ partition: 'validation' })
  expect(validation.isExploratory).toBe(true)
  expect(validation.cases.map(({ caseKey }) => caseKey)).toEqual(['case-c'])
})

it('qualifies measured launched holdout evidence for owner review only', () => {
  const candidate = builtOf()
  const evidence = evidenceOf(
    loopPolicyCandidateDigest(candidate),
    candidate.baselinePolicyDigest,
    { datasetDigest: candidate.dataset.digest }
  )
  const outcome = qualifyLoopShadow(candidate, evidence, NOW, true)
  expect(outcome).toEqual({ eligibleForOwnerReview: true, isActive: false, reasons: [] })
})

it('never qualifies scripted, recorded or non-holdout evidence', () => {
  const candidate = builtOf()
  const digest = loopPolicyCandidateDigest(candidate)
  const base = { datasetDigest: candidate.dataset.digest }
  const codes = (overrides: Partial<LoopShadowEvidence>): string[] =>
    qualifyLoopShadow(
      candidate,
      evidenceOf(digest, candidate.baselinePolicyDigest, { ...base, ...overrides }),
      NOW,
      true
    ).reasons.map(({ code }) => code)
  expect(codes({ nature: 'simulated' })).toContain('evidence_simulated')
  expect(codes({ origin: 'recorded' })).toContain('evidence_recorded')
  expect(codes({ partition: 'validation' })).toContain('deployment_partition_not_qualified')
  expect(codes({ candidateDigest: '9'.repeat(64) })).toContain('loop_candidate_changed')
  expect(codes({ baselinePolicyDigest: '9'.repeat(64) })).toContain('loop_baseline_changed')
  expect(codes({ datasetDigest: '9'.repeat(64) })).toContain('loop_dataset_changed')
  expect(codes({ providersDigest: null })).toContain('loop_providers_unknown')
  expect(codes({ coverageUnits: 1 })).toContain('sample_below_minimum')
  expect(codes({ evaluator: OWNER })).toContain('loop_evaluator_not_independent')
  expect(codes({ constraints: [] })).toContain('loop_critical_constraint')
  expect(
    qualifyLoopShadow(
      candidate,
      evidenceOf(digest, candidate.baselinePolicyDigest, base),
      NOW,
      false
    ).reasons.map(({ code }) => code)
  ).toContain('loop_candidate_not_intact')
  expect(
    qualifyLoopShadow(
      candidate,
      evidenceOf(digest, candidate.baselinePolicyDigest, base),
      NOW + 2 * DAY,
      true
    ).reasons.map(({ code }) => code)
  ).toContain('loop_candidate_approval_expired')
})

it('refuses shadow qualification for an exploratory validation candidate', () => {
  const candidate = builtOf({ partition: 'validation' })
  const evidence = evidenceOf(
    loopPolicyCandidateDigest(candidate),
    candidate.baselinePolicyDigest,
    { datasetDigest: candidate.dataset.digest }
  )
  const outcome = qualifyLoopShadow(candidate, evidence, NOW, true)
  expect(outcome.eligibleForOwnerReview).toBe(false)
  expect(outcome.reasons.map(({ code }) => code)).toContain('loop_candidate_partition_exploratory')
})
