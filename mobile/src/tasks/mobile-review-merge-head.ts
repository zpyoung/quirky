import type { TasksSupportState } from './mobile-tasks-provider-detail-types'
import { normalizePRHeadSha } from '../../../src/shared/github/pull-request-head-sha'
import type { RpcClient } from '../transport/rpc-client'

export function requireMobileReviewMergeHead(
  client: RpcClient,
  support: TasksSupportState,
  observed: string | undefined,
  provider: 'github' | 'gitlab' = 'github'
): string {
  if (
    support.kind !== 'supported' ||
    support.client !== client ||
    !support.githubMergeHeadFencing
  ) {
    throw new Error('Update the workspace host to merge safely.')
  }
  const head = normalizePRHeadSha(observed)
  if (!head) {
    const review = provider === 'gitlab' ? 'merge request' : 'pull request'
    throw new Error(`Open the ${review} details and load its head before merging.`)
  }
  return head
}
