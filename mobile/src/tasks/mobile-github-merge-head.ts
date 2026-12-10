import type { TasksSupportState } from './mobile-tasks-provider-detail-types'
import { normalizePRHeadSha } from '../../../src/shared/github/pull-request-head-sha'
import type { RpcClient } from '../transport/rpc-client'

export function requireMobileGithubMergeHead(
  client: RpcClient,
  support: TasksSupportState,
  observed: string | undefined
): string {
  const head = normalizePRHeadSha(observed)
  if (!head) {
    throw new Error('Open the pull request details and load its head before merging.')
  }
  if (
    support.kind !== 'supported' ||
    support.client !== client ||
    !support.githubMergeHeadFencing
  ) {
    throw new Error('Update the workspace host to merge safely.')
  }
  return head
}
