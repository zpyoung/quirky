import { expect, it } from 'vitest'
import type { Actor } from '../evidence/evidence-records'
import type { JudgedLoop, LoopOutcome } from './loop-outcomes'
import { judgedLoop } from './loop-scenario.fixture'
import type { LoopSummary } from './loop-record'
import {
  loopRecommendationSchema,
  loopRecommendationScope,
  recommendLoopPolicy,
  revalidateLoopRecommendation,
  type LoopConditions,
  type LoopRecommendationInput
} from './loop-recommendation'

const FAILED: LoopOutcome = { state: 'failed', from: 'issue', reason: 'reverted' }
const UNKNOWN: LoopOutcome = { state: 'unknown', from: 'loop', reason: 'issue_not_linked' }
const OWNER: Actor = { kind: 'user', id: 'owner' }
const FAMILY_DIGEST = 'a'.repeat(64)
const RULE_DIGEST = 'b'.repeat(64)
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

/** One recorded family per issue, as the family registry would hold them. */
const familyMapFor = (loops: readonly JudgedLoop[]): Map<string, string> =>
  new Map(
    loops.flatMap((loop) => {
      const identity = loop.link?.issueKey ?? loop.issueId
      return identity === null ? [] : [[identity, `family-${identity}`]]
    })
  )

const inputOf = (overrides: Partial<LoopRecommendationInput> = {}): LoopRecommendationInput => {
  const loops = overrides.loops ?? qualifiedLoops()
  return {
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
    now: Date.parse('2026-09-01T00:00:00.000Z'),
    ...overrides
  }
}

const standingOf = (
  loops: readonly JudgedLoop[],
  overrides: Partial<Parameters<typeof revalidateLoopRecommendation>[1]> = {}
) => ({
  loops,
  isHistoryComplete: true,
  familyOf: familyMapFor(loops),
  familyDigest: FAMILY_DIGEST,
  ruleDigest: RULE_DIGEST,
  withdrawnScopes: [],
  selectedPolicyDigest: null,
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
    familyDigest: FAMILY_DIGEST,
    ruleDigest: RULE_DIGEST,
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

it('refuses attempts that are not proved independent, across both setups', () => {
  const loops = qualifiedLoops()
  // The same issue attempted under the winning and the losing setup.
  const acrossPolicies = loops.map((loop, index) =>
    index === 0 ? { ...loop, issueId: loops[20].issueId } : loop
  )
  expect(codesOf(inputOf({ loops: acrossPolicies }))).toContain('loop_evidence_not_independent')
  // Two issues in one recorded family.
  const sameFamily = familyMapFor(loops)
  const firstFamily = sameFamily.get(loops[0].issueId ?? '') ?? ''
  sameFamily.set(loops[1].issueId ?? '', firstFamily)
  expect(codesOf(inputOf({ loops, familyOf: sameFamily }))).toContain(
    'loop_evidence_not_independent'
  )
  // No recorded family at all proves nothing, whatever the task class.
  expect(codesOf(inputOf({ loops, familyOf: new Map() }))).toContain(
    'loop_evidence_not_independent'
  )
  // A known outcome with no linked issue proves nothing either.
  const unlinked = loops.map((loop, index) => (index === 0 ? { ...loop, issueId: null } : loop))
  expect(codesOf(inputOf({ loops: unlinked }))).toContain('loop_evidence_not_independent')
  // A loop identity counted twice.
  expect(codesOf(inputOf({ loops: [...loops, loops[0]] }))).toContain('loop_duplicate_identity')
})

it('refuses a withdrawn setup and keeps the stored choice instead of overwriting it', () => {
  const recommendation = qualified()
  expect(
    codesOf(
      inputOf({
        withdrawnScopes: [loopRecommendationScope(CONDITIONS, recommendation.policyDigest)]
      })
    )
  ).toEqual(['loop_policy_withdrawn'])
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
  expect(revalidateLoopRecommendation(recommendation, standingOf(loops))).toEqual({ ok: true })
  // A caller that grouped the history once passes its cohort instead of rescanning.
  expect(
    revalidateLoopRecommendation(recommendation, {
      ...standingOf(loops),
      loops: [],
      cohortLoops: loops
    })
  ).toEqual({ ok: true })

  const opened: Change = (before) => ({ ...before, state: 'open' })
  const withOpen = [...loops, judgedLoop('fresh-open', { issueId: 'SHOP-open' }, opened)]
  const changed = revalidateLoopRecommendation(recommendation, standingOf(withOpen))
  expect(changed.ok).toBe(false)
  if (!changed.ok) {
    expect(changed.reasons.map(({ code }) => code)).toContain('loop_evidence_changed')
    expect(changed.fallbackDigest).toBeNull()
  }
})

it('invalidates after a policy change, a late regression, withdrawal or a new choice', () => {
  const recommendation = qualified()
  const loops = qualifiedLoops()

  const altered = loops.map((loop, index) =>
    index === 0 && loop.summary
      ? {
          ...loop,
          summary: { ...loop.summary, policy: { ...loop.summary.policy, pacing: 'interval' } }
        }
      : loop
  )
  expect(revalidateLoopRecommendation(recommendation, standingOf(altered)).ok).toBe(false)

  const regressed = loops.map((loop, index) =>
    index === 0 ? { ...loop, laterProblem: true } : loop
  )
  const regressedStanding = revalidateLoopRecommendation(recommendation, standingOf(regressed))
  expect(regressedStanding.ok ? [] : regressedStanding.reasons.map(({ code }) => code)).toContain(
    'loop_late_regression'
  )

  const withdrawn = revalidateLoopRecommendation(
    recommendation,
    standingOf(loops, {
      withdrawnScopes: [loopRecommendationScope(CONDITIONS, recommendation.policyDigest)]
    })
  )
  expect(withdrawn.ok ? [] : withdrawn.reasons.map(({ code }) => code)).toContain(
    'loop_policy_withdrawn'
  )

  const chosen = revalidateLoopRecommendation(
    recommendation,
    standingOf(loops, { selectedPolicyDigest: 'f'.repeat(64) })
  )
  expect(chosen.ok ? [] : chosen.reasons.map(({ code }) => code)).toContain(
    'loop_selection_already_chosen'
  )
  if (!chosen.ok) {
    // The fallback is the choice in force now, not the snapshot from creation time.
    expect(chosen.fallbackDigest).toBe('f'.repeat(64))
  }
})

it('invalidates when the rule, the families or a loop link change underneath it', () => {
  const recommendation = qualified()
  const loops = qualifiedLoops()

  const ruled = revalidateLoopRecommendation(
    recommendation,
    standingOf(loops, { ruleDigest: 'c'.repeat(64) })
  )
  expect(ruled.ok ? [] : ruled.reasons.map(({ code }) => code)).toContain('loop_rule_changed')

  const familied = revalidateLoopRecommendation(
    recommendation,
    standingOf(loops, { familyDigest: 'd'.repeat(64) })
  )
  expect(familied.ok ? [] : familied.reasons.map(({ code }) => code)).toContain(
    'loop_family_changed'
  )

  const relinked = loops.map((loop, index) =>
    index === 0
      ? {
          ...loop,
          issueId: 'SHOP-elsewhere',
          link: {
            issueKey: 'linear:SHOP-elsewhere',
            by: 'owner',
            at: 0,
            note: 'moved'
          }
        }
      : loop
  )
  const moved = revalidateLoopRecommendation(recommendation, standingOf(relinked))
  expect(moved.ok ? [] : moved.reasons.map(({ code }) => code)).toContain('loop_evidence_changed')
})

it('scopes the same setup per cohort: withdrawal and choice do not cross cohorts', () => {
  const featureConditions: LoopConditions = { ...CONDITIONS, taskClass: 'feature' }
  const cohortLoopsFor = (taskClass: string, prefix: string): JudgedLoop[] => [
    ...many(20, `${prefix}fresh`, { taskClass }),
    ...many(20, `${prefix}same`, { taskClass, outcome: FAILED }, continues)
  ]
  const bugLoops = cohortLoopsFor('bug-fix', '')
  const featureLoops = cohortLoopsFor('feature', 'feat-')
  const bug = recommendLoopPolicy(inputOf({ loops: bugLoops }))
  const feature = recommendLoopPolicy(
    inputOf({ loops: featureLoops, conditions: featureConditions })
  )
  expect(bug.ok && feature.ok).toBe(true)
  if (!bug.ok || !feature.ok) {
    throw new Error('expected both cohorts to qualify')
  }
  // The same setup, a different cohort: same policy, different scope.
  expect(bug.recommendation.policyDigest).toBe(feature.recommendation.policyDigest)
  expect(loopRecommendationScope(CONDITIONS, bug.recommendation.policyDigest)).not.toBe(
    loopRecommendationScope(featureConditions, feature.recommendation.policyDigest)
  )
  const bugScope = loopRecommendationScope(CONDITIONS, bug.recommendation.policyDigest)
  expect(
    codesOf(
      inputOf({
        loops: bugLoops,
        withdrawnScopes: [bugScope]
      })
    )
  ).toEqual(['loop_policy_withdrawn'])
  // Withdrawing the bug-fix cohort leaves the feature cohort untouched.
  const featureAgain = recommendLoopPolicy(
    inputOf({ loops: featureLoops, conditions: featureConditions, withdrawnScopes: [bugScope] })
  )
  expect(featureAgain.ok).toBe(true)
  // A choice recorded for one cohort is not inherited by the other.
  const chosenElsewhere = recommendLoopPolicy(
    inputOf({
      loops: featureLoops,
      conditions: featureConditions,
      selectedPolicyDigest: 'f'.repeat(64)
    })
  )
  expect(chosenElsewhere.ok).toBe(false)
  const bugWithFeatureChoice = recommendLoopPolicy(
    inputOf({ loops: bugLoops, selectedPolicyDigest: bug.recommendation.policyDigest })
  )
  expect(bugWithFeatureChoice.ok).toBe(true)
})
