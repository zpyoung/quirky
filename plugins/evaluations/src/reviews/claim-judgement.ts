import { DatasetProblem } from '../dataset/case-store'
import type { DatasetExperiments } from '../dataset/dataset-experiments'
import { contentDigest, type ExpectedChange } from '../dataset/evaluation-case'
import type { BehaviorEntry, BehaviorPlan } from './behavior-plan'
import {
  hasEnded,
  inComparisonOrder,
  nextUndecided,
  type JudgedCase,
  type JudgedExperiment
} from './review-judgement'
import type { Claim } from './review-report'
import type { ClaimRuling, ReviewExperiment, ReviewStore, StoredReview } from './review-store'

/** `supported` is seen in the code, `inferred` depends on something, and both are correct. */
export type ClaimVerdict = 'supported' | 'inferred' | 'wrong' | 'unresolved'
export type JudgedClaim = {
  groupId: string
  taskId: string
  claim: Claim & { located: boolean }
  verdict: ClaimVerdict
  /** The expected changes it is about, right or wrong. */
  expectedIds: string[]
  /** Every review that made it, once however often it did. */
  reports: { armId: string; repeat: number }[]
}
export type JudgedBehavior = {
  settings: BehaviorPlan
  claims: JudgedClaim[]
  /** The records that weren't erased, by the digest of the inputs they are about. */
  records: ReadonlyMap<string, BehaviorEntry>
  /** Experiments that already had reviews of these cases when this one was registered. */
  earlierComparisons: number
}

/** Only the same words about the same place are one claim. Likeness can't tell a denial apart. */
const claimKey = (taskId: string, { path, line, basis, statement }: Claim) =>
  JSON.stringify([taskId, path, line, basis, statement.toLowerCase().replace(/\s+/g, ' ').trim()])

function verdictOf({ basis }: Claim, ruling: ClaimRuling | undefined): ClaimVerdict {
  if (!ruling) {
    return 'unresolved'
  }
  if (!ruling.correct) {
    return 'wrong'
  }
  return basis === 'observed' ? 'supported' : 'inferred'
}

function groupClaims(
  reviewId: string,
  reviews: readonly StoredReview[],
  rulings: ReadonlyMap<string, ClaimRuling>
): JudgedClaim[] {
  const groups = new Map<string, JudgedClaim>()
  for (const { taskId, armId, repeat, position, state, report } of reviews) {
    const claims = state === 'completed' && report && 'claims' in report ? report.claims : []
    for (const [index, claim] of (claims ?? []).entries()) {
      const key = claimKey(taskId, claim)
      const known = groups.get(key)
      if (known) {
        if (!known.reports.some((other) => other.armId === armId && other.repeat === repeat)) {
          known.reports.push({ armId, repeat })
        }
        continue
      }
      const groupId = contentDigest([reviewId, 'claim', position, index]).slice(0, 32)
      const ruling = rulings.get(groupId)
      groups.set(key, {
        groupId,
        taskId,
        claim,
        verdict: verdictOf(claim, ruling),
        expectedIds: ruling?.expectedIds ?? [],
        reports: [{ armId, repeat }]
      })
    }
  }
  return [...groups.values()]
}

/** What reviewers said the change does, and what they were given to say it. Null for other plans. */
export function judgeBehavior(
  experiments: DatasetExperiments,
  store: ReviewStore,
  { reviewId, plan, experimentId }: ReviewExperiment
): JudgedBehavior | null {
  if (!plan.behavior || !experimentId) {
    return null
  }
  const rulings = new Map(
    store
      .rulings(reviewId)
      .flatMap((ruling) => (ruling.verdict === 'claim' ? [[ruling.groupId, ruling] as const] : []))
  )
  return {
    settings: plan.behavior,
    claims: groupClaims(reviewId, inComparisonOrder(plan, store.reviews(reviewId)), rulings),
    records: store.records(reviewId),
    earlierComparisons: experiments.earlierComparisons(experimentId)
  }
}

export const undecidedClaims = ({ claims }: Pick<JudgedBehavior, 'claims'>): JudgedClaim[] =>
  claims.filter(({ verdict }) => verdict === 'unresolved')

function nearestFirst(claim: Claim, { behavior }: JudgedCase): ExpectedChange[] {
  const distance = ({ path, line }: ExpectedChange) =>
    path === claim.path && line !== null && claim.line !== null
      ? Math.abs(line - claim.line)
      : path === claim.path
        ? Number.MAX_SAFE_INTEGER
        : Infinity
  return [...(behavior?.expected ?? [])].sort((a, b) => {
    const [left, right] = [distance(a), distance(b)]
    return left === right ? 0 : left - right
  })
}

/** The next claim for a person, once no finding is left. It says nothing about who made it. */
export function nextClaim(
  experiment: ReviewExperiment,
  judged: JudgedExperiment,
  behavior: JudgedBehavior
) {
  const open =
    hasEnded(experiment) && nextUndecided(experiment, judged).remaining === 0
      ? undecidedClaims(behavior).sort((a, b) => a.groupId.localeCompare(b.groupId))
      : []
  const [next] = open
  const about = judged.cases.find(({ taskId }) => taskId === next?.taskId)
  return {
    remaining: open.length,
    next:
      next && about
        ? {
            groupId: next.groupId,
            caseKey: about.caseKey,
            requirements: about.requirements,
            claim: next.claim,
            expected: nearestFirst(next.claim, about).map(
              ({ recordedAs: _recordedAs, ...change }) => change
            )
          }
        : null
  }
}

/** Saves one decision about a claim. It is no defect decision and can't be changed. */
export function decideClaim(
  store: ReviewStore,
  experiment: ReviewExperiment,
  { cases }: JudgedExperiment,
  { claims }: Pick<JudgedBehavior, 'claims'>,
  groupId: string,
  ruling: Omit<ClaimRuling, 'verdict'>,
  by: string
): void {
  const { reviewId, experimentId } = experiment
  const found = claims.find((item) => item.groupId === groupId)
  const about = cases.find(({ taskId }) => taskId === found?.taskId)
  if (!experimentId || !found || !about) {
    throw new DatasetProblem('finding_not_found')
  }
  if (!hasEnded(experiment)) {
    throw new DatasetProblem('reviews_running')
  }
  if (found.verdict !== 'unresolved') {
    throw new DatasetProblem('already_decided')
  }
  const expectedIds = [...new Set(ruling.expectedIds)]
  const named = (about.behavior?.expected ?? []).filter(({ id }) => expectedIds.includes(id))
  if (named.length < expectedIds.length) {
    throw new DatasetProblem('expected_change_not_found')
  }
  // Stating a possibility as a fact is wrong, whatever else is right about it.
  if (
    ruling.correct &&
    found.claim.basis === 'observed' &&
    named.some(({ basis }) => basis === 'conditional')
  ) {
    throw new DatasetProblem('claim_basis_differs')
  }
  const { taskId, isPublic } = about
  store.rule(
    { reviewId, experimentId },
    { groupId, taskId, isPublic },
    { ...ruling, verdict: 'claim', expectedIds },
    by
  )
}
