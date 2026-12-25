import {
  foldBudget,
  summarizeBudget,
  type BudgetOperation,
  type BudgetState
} from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  cohortKey,
  decisionReason,
  epochMsSchema,
  isSameActor,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { shadowAllowanceId } from './deployment-budget'
import type { Deployment, DeploymentPhase } from './deployment-record'

export const shadowInputSchema = z.strictObject({
  inputDigest: sha256Schema,
  /** The read-only copy the shadow reviewer gets. Never the live workspace. */
  snapshotDigest: sha256Schema.nullable(),
  cohort: taskCohortSchema
})

const reviewSideSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('complete'),
    verdict: z.enum(['pass', 'block']),
    inputDigest: sha256Schema,
    findingKeys: z.array(tokenSchema).max(256)
  }),
  z.strictObject({ status: z.literal('incomplete'), reason: tokenSchema })
])

export const shadowReviewSchema = z.strictObject({
  version: z.literal(1),
  reviewId: tokenSchema,
  deploymentId: tokenSchema,
  inputDigest: sha256Schema,
  /** The candidate ran in its own context, on a snapshot. */
  isIsolated: z.boolean(),
  live: reviewSideSchema,
  candidate: reviewSideSchema,
  adjudication: z
    .strictObject({
      favours: z.enum(['live', 'candidate', 'unresolved']),
      actor: actorSchema,
      evidenceIds: z.array(tokenSchema).max(16),
      at: epochMsSchema
    })
    .nullable()
})

export type ShadowInput = z.infer<typeof shadowInputSchema>
export type ShadowReview = z.infer<typeof shadowReviewSchema>

export type ShadowAdmission =
  | { kind: 'admitted'; operationId: string; budget: BudgetState }
  | { kind: 'skipped'; reasons: DecisionReason[]; budget: BudgetState }

/** Holds the money first. One input gets one review, whatever number of times it is offered. */
export function admitShadowReview(input: {
  deployment: Deployment
  phase: DeploymentPhase
  review: ShadowInput
  usageProblems: readonly DecisionReason[]
  budget: BudgetState
  bound: Pick<BudgetOperation, 'bound' | 'boundKind'>
  now: number
}): ShadowAdmission {
  const { deployment, phase, review, budget, now } = input
  const key = cohortKey(review.cohort)
  const operationId = `shadow_${canonicalDigest('shadow-review', [
    deployment.id,
    review.inputDigest
  ]).slice(0, 40)}`
  const reasons = [
    ...(phase === 'shadow' ? [] : [decisionReason('shadow_not_running', phase)]),
    ...(key !== null && key === cohortKey(deployment.cohort)
      ? []
      : [decisionReason(key === null ? 'cohort_unknown' : 'cohort_mismatch', key)]),
    ...(review.snapshotDigest === null ? [decisionReason('snapshot_missing')] : []),
    ...(input.bound.bound.costMicros === null ? [decisionReason('cost_unbounded')] : []),
    ...input.usageProblems,
    ...(Object.hasOwn(budget.operations, operationId)
      ? [decisionReason('already_admitted', operationId)]
      : [])
  ]
  if (reasons.length > 0) {
    return { kind: 'skipped', reasons, budget }
  }
  const { state, outcome } = foldBudget(budget, {
    type: 'reserve',
    now,
    operation: {
      opId: operationId,
      digest: canonicalDigest('shadow-input', review),
      allowanceId: shadowAllowanceId(deployment),
      kind: 'reviewer',
      pool: 'work',
      round: null,
      slots: 1,
      uses: {},
      metered: true,
      ...input.bound
    }
  })
  return outcome.ok
    ? { kind: 'admitted', operationId, budget: state }
    : {
        kind: 'skipped',
        reasons: [decisionReason('budget_refused', outcome.reason)],
        budget
      }
}

/** What to release or stop once the shadow phase is over. */
export function outstandingShadowReviews(
  budget: BudgetState,
  deployment: Deployment
): { operationId: string; state: 'reserved' | 'dispatched' | 'uncertain' }[] {
  return Object.entries(budget.operations).flatMap(([operationId, { request, state }]) =>
    request.allowanceId === shadowAllowanceId(deployment) &&
    (state === 'reserved' || state === 'dispatched' || state === 'uncertain')
      ? [{ operationId, state }]
      : []
  )
}

type Agreement = 'agree' | 'candidate-only-blocks' | 'live-only-blocks' | 'incomplete'

function agreementOf(review: ShadowReview): Agreement {
  const { live, candidate, inputDigest, isIsolated } = review
  if (
    !isIsolated ||
    live.status !== 'complete' ||
    candidate.status !== 'complete' ||
    live.inputDigest !== inputDigest ||
    candidate.inputDigest !== inputDigest
  ) {
    return 'incomplete'
  }
  return live.verdict === candidate.verdict
    ? 'agree'
    : candidate.verdict === 'block'
      ? 'candidate-only-blocks'
      : 'live-only-blocks'
}

export type ShadowSummary = {
  counts: Record<Agreement, number>
  disagreements: {
    reviewId: string
    agreement: Agreement
    favours: 'live' | 'candidate' | 'unresolved'
    evidenceIds: string[]
  }[]
  /** Null when any of it is unknown. */
  incrementalCostMicros: number | null
  reasons: DecisionReason[]
}

/** For the owner to read. Nothing here is an input to a gate, a worker or the live review. */
export function summarizeShadow(input: {
  deployment: Deployment
  reviews: readonly ShadowReview[]
  budget: BudgetState
}): ShadowSummary {
  const { deployment } = input
  const reviews = [
    ...new Map(
      input.reviews
        .filter(({ deploymentId }) => deploymentId === deployment.id)
        .map((review) => [review.inputDigest, review])
    ).values()
  ]
  const counts: ShadowSummary['counts'] = {
    agree: 0,
    'candidate-only-blocks': 0,
    'live-only-blocks': 0,
    incomplete: 0
  }
  const rows = reviews.map((review) => ({ review, agreement: agreementOf(review) }))
  for (const { agreement } of rows) {
    counts[agreement] += 1
  }
  const disagreements = rows.flatMap(({ review: { reviewId, adjudication }, agreement }) => {
    if (agreement === 'agree' || agreement === 'incomplete') {
      return []
    }
    const isUsable =
      adjudication !== null &&
      adjudication.evidenceIds.length > 0 &&
      !deployment.authors.some((author) => isSameActor(author, adjudication.actor))
    return [
      {
        reviewId,
        agreement,
        favours: isUsable ? adjudication.favours : ('unresolved' as const),
        evidenceIds: adjudication?.evidenceIds ?? []
      }
    ]
  })
  const cost = summarizeBudget(input.budget, shadowAllowanceId(deployment))
  const isCostKnown = cost !== null && !cost.remainingIsUpperBound && cost.heldMicros === 0
  const unresolved = disagreements.filter(({ favours }) => favours === 'unresolved')
  return {
    counts,
    disagreements,
    incrementalCostMicros: isCostKnown ? (cost.spentMicros ?? 0) : null,
    reasons: [
      ...(counts.incomplete > 0
        ? [decisionReason('reviews_incomplete', String(counts.incomplete))]
        : []),
      ...(unresolved.length > 0
        ? [
            decisionReason(
              'disagreements_unresolved',
              null,
              unresolved.map(({ reviewId }) => reviewId)
            )
          ]
        : []),
      ...(isCostKnown ? [] : [decisionReason('shadow_cost_unknown')])
    ]
  }
}
