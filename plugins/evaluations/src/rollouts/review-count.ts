import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import type { DeploymentState } from './deployment-state'
import { countReviewed } from './deployment-trial'
import { answerOrNull, claimSend, retryAfter, type Clock } from './outside-calls'
import {
  reviewReplySchema,
  reviewRequestSchema,
  type ReviewRequest,
  type SelectionOwner
} from './selection-owner'

const REVIEW_SEND = 'review-count'

/** Keeps one open row at most, because a higher count says all that a lower one did. */
export function storeReviewCount(
  records: EvaluationRecords,
  key: StateKey,
  state: DeploymentState,
  now: number
): void {
  const rows = records.sends(key).filter(({ kind }) => kind === REVIEW_SEND)
  const last = rows.at(-1)
  const told = last ? reviewRequestSchema.parse(last.request).reviewedRuns : 0
  const isTrial = state.phase === 'limited'
  const reviewedRuns = isTrial ? countReviewed(state) : told
  if (last && last.status !== 'closed' && (!isTrial || reviewedRuns > told)) {
    records.moveSend(key.projectKey, last.operationId, last.status, { status: 'closed' })
  }
  if (reviewedRuns > told) {
    const deploymentId = state.deployment.id
    const operationId = `evaluations:reviewed:${deploymentId}:${reviewedRuns}`
    const request: ReviewRequest = { operationId, deploymentId, reviewedRuns }
    records.addSend({
      key,
      operationId,
      kind: REVIEW_SEND,
      subjectId: deploymentId,
      request,
      at: now,
      dueAt: now
    })
  }
}

/** A count only goes up, so after a lost answer the same one is simply sent again. */
export async function sendReviewCount(
  records: EvaluationRecords,
  owner: SelectionOwner,
  key: StateKey,
  clock: Clock
): Promise<DecisionReason[]> {
  const claimed = claimSend(records, key, REVIEW_SEND, clock.now())
  if (claimed === null) {
    return []
  }
  const request = reviewRequestSchema.parse(claimed.request)
  const reply = await answerOrNull(reviewReplySchema, () => owner.review(request))
  const now = clock.now()
  records.transaction(() =>
    records.moveSend(
      key.projectKey,
      request.operationId,
      'unknown',
      reply === null
        ? { status: 'unknown', dueAt: now + retryAfter(claimed.failures) }
        : { status: 'closed', reply }
    )
  )
  return reply?.status === 'refused'
    ? [decisionReason('review_count_refused', String(request.reviewedRuns))]
    : []
}
