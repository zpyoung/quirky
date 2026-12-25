import {
  foldBudget,
  type BudgetEvent,
  type BudgetState
} from '@quirky/plugin-sdk/budget-reservations'
import { expect, it } from 'vitest'
import {
  deploymentUsage,
  NO_TRIAL_SPEND,
  openDeploymentBudget,
  usageProblems
} from './deployment-budget'
import { COHORT, deployment, sha, START } from './deployment-fixtures'
import { admitShadowReview, summarizeShadow, type ShadowReview } from './shadow-review'

const input = (character: string) => ({
  inputDigest: sha(character),
  snapshotDigest: sha('e'),
  cohort: COHORT
})
const admit = (
  budget: BudgetState,
  character: string,
  change: Partial<Parameters<typeof admitShadowReview>[0]> = {}
) =>
  admitShadowReview({
    deployment,
    phase: 'shadow',
    review: input(character),
    problems: usageProblems(deployment, deploymentUsage(budget, deployment, NO_TRIAL_SPEND), false),
    budget,
    bound: {
      bound: { costMicros: 600_000, activeMs: null },
      boundKind: { costMicros: 'enforced', activeMs: 'none' }
    },
    now: START,
    ...change
  })
const skipCodes = (admission: ReturnType<typeof admit>) =>
  admission.kind === 'skipped' ? admission.reasons.map(({ code }) => code) : []
const fold = (state: BudgetState, ...events: BudgetEvent[]): BudgetState =>
  events.reduce((current, event) => {
    const step = foldBudget(current, event)
    expect(step.outcome.ok).toBe(true)
    return step.state
  }, state)
const admitted = () => {
  const admission = admit(openDeploymentBudget(deployment), 'a')
  if (admission.kind !== 'admitted') {
    throw new Error('not_admitted')
  }
  return admission
}

it('holds money for one review per input and stops at the shared cap', () => {
  const { budget } = admitted()
  expect(skipCodes(admit(budget, 'a'))).toEqual(['already_admitted'])
  expect(admit(budget, 'b')).toMatchObject({
    kind: 'skipped',
    reasons: [{ code: 'budget_refused', subject: 'limit-reached' }]
  })
})

it('admits nothing after a cancellation, outside the cohort or without a snapshot', () => {
  const budget = openDeploymentBudget(deployment)
  expect(skipCodes(admit(budget, 'a', { phase: 'cancelled' }))).toEqual(['shadow_not_running'])
  expect(
    skipCodes(
      admit(budget, 'a', {
        review: { ...input('a'), snapshotDigest: null, cohort: { ...COHORT, risk: null } }
      })
    )
  ).toEqual(['cohort_unknown', 'snapshot_missing'])
})

it('keeps the money of a review whose cost is unknown, and refuses one without a bound', () => {
  const { budget, operationId } = admitted()
  const finished = fold(
    budget,
    { type: 'dispatch', opId: operationId, now: START },
    { type: 'finish', opId: operationId, quality: 'unavailable', activeMs: null }
  )
  expect(skipCodes(admit(finished, 'b'))).toEqual(['budget_refused'])
  expect(summarizeShadow({ deployment, reviews: [], budget: finished })).toMatchObject({
    incrementalCostMicros: null,
    reasons: [{ code: 'shadow_cost_unknown' }]
  })
  const guessed = {
    bound: { costMicros: 1, activeMs: null },
    boundKind: { costMicros: 'estimate', activeMs: 'none' }
  } as const
  expect(admit(openDeploymentBudget(deployment), 'a', { bound: guessed })).toMatchObject({
    reasons: [{ code: 'budget_refused', subject: 'unbounded' }]
  })
  const unbounded = {
    bound: { costMicros: null, activeMs: null },
    boundKind: { costMicros: 'none', activeMs: 'none' }
  } as const
  expect(skipCodes(admit(openDeploymentBudget(deployment), 'a', { bound: unbounded }))).toEqual([
    'cost_unbounded'
  ])
})

it('reports the measured extra cost', () => {
  const { budget, operationId } = admitted()
  const finished = fold(
    budget,
    { type: 'dispatch', opId: operationId, now: START },
    { type: 'bind', opId: operationId, sourceKey: 'chat', baselineMicros: 0 },
    { type: 'observe', sourceKey: 'chat', cumulativeMicros: 250, quality: 'reported', final: true },
    { type: 'finish', opId: operationId, quality: 'reported', activeMs: 5 }
  )
  expect(summarizeShadow({ deployment, reviews: [], budget: finished }).incrementalCostMicros).toBe(
    250
  )
})

it('counts disagreements, and trusts neither an incomplete review nor an author', () => {
  const side = (character: string, verdict: 'pass' | 'block') => ({
    status: 'complete' as const,
    verdict,
    inputDigest: sha(character),
    findingKeys: []
  })
  const review = (
    character: string,
    live: 'pass' | 'block',
    candidate: 'pass' | 'block',
    change: Partial<ShadowReview> = {}
  ): ShadowReview => ({
    version: 1,
    reviewId: `review-${character}`,
    deploymentId: deployment.id,
    inputDigest: sha(character),
    isIsolated: true,
    live: side(character, live),
    candidate: side(character, candidate),
    adjudication: null,
    ...change
  })
  const adjudicate = (id: string) => ({
    favours: 'candidate' as const,
    actor: { kind: 'user' as const, id },
    evidenceIds: ['defect-1'],
    at: START
  })
  const summary = summarizeShadow({
    deployment,
    budget: openDeploymentBudget(deployment),
    reviews: [
      review('1', 'pass', 'pass'),
      review('2', 'pass', 'block', { adjudication: adjudicate('judge') }),
      review('3', 'block', 'pass', { adjudication: adjudicate('author') }),
      review('4', 'pass', 'pass', { candidate: { status: 'incomplete', reason: 'timeout' } }),
      review('5', 'pass', 'pass', { isIsolated: false }),
      review('6', 'pass', 'pass', { candidate: side('7', 'pass') })
    ]
  })
  expect(summary.counts).toEqual({
    agree: 1,
    'candidate-only-blocks': 1,
    'live-only-blocks': 1,
    incomplete: 3
  })
  expect(summary.disagreements.map(({ favours }) => favours)).toEqual(['candidate', 'unresolved'])
})
