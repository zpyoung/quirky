import type { BehaviorReviewAsk } from '../../../src/shared/behavior-review/follow-behavior-review'
import {
  reviewBehaviorAnswer,
  type ReviewBehaviorState
} from '../../../src/shared/behavior-review/review-behavior-answer'
import {
  GIT_REVIEW_BEHAVIOR_METHOD,
  GitReviewBehaviorResultSchema,
  type GitReviewBehaviorParams,
  type ReviewedVersions
} from '../../../src/shared/rpc-contract/review-behavior-params'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { ReviewScreenState } from './mobile-diff-review-screen-model'

const reviewBehaviorRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.review-behavior',
    method: GIT_REVIEW_BEHAVIOR_METHOD,
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('review-behavior', GitReviewBehaviorResultSchema)
  })
)

const READ_TIMEOUT_MS = 30_000

export type MobileReviewedVersions = {
  versions: ReviewedVersions
  refs?: GitReviewBehaviorParams['refs']
}

/** The two versions the review screen compares, or null while it only has uncommitted files. */
export function mobileReviewedVersions(
  screen: ReviewScreenState,
  workspaceId: string
): MobileReviewedVersions | null {
  if (screen.kind !== 'ready') {
    return null
  }
  const place = { member: { workspaceId }, provider: 'git' } as const
  if (screen.commit) {
    const { oid, parentOid } = screen.commit
    // An older host leaves the parent out, which doesn't make this the first commit.
    return parentOid === undefined
      ? null
      : { versions: { ...place, comparison: { mode: 'direct', base: parentOid, head: oid } } }
  }
  const branch = screen.branchCompare?.summary
  if (branch?.status !== 'ready' || !branch.baseOid || !branch.headOid) {
    return null
  }
  return {
    versions: {
      ...place,
      comparison: { mode: 'merge-base', base: branch.baseOid, head: branch.headOid }
    },
    ...(branch.compareRef ? { refs: { base: branch.baseRef, head: branch.compareRef } } : {})
  }
}

/** How the reviewed versions behave differently, or null when the answer is about another head.
 *  Rejects when the host could not be asked or answered with an error. */
export async function readMobileReviewBehavior(
  client: RpcClient,
  { versions, refs }: MobileReviewedVersions,
  ask: BehaviorReviewAsk
): Promise<ReviewBehaviorState | null> {
  const response = await reviewBehaviorRead.request(
    client,
    { ...versions, ...(refs ? { refs } : {}), ...ask },
    { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
  )
  const reply = reviewBehaviorRead.interpret(response)
  if (reply === null) {
    throw new Error('The host could not compare these versions.')
  }
  return reviewBehaviorAnswer(versions, reply)
}
