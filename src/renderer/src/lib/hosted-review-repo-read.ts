import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  hostedReviewRepoOwnerTarget,
  localHostedReviewRepoParams
} from '@/store/slices/hosted-review-cache-state'
import type { HostedReviewForBranchArgs, HostedReviewInfo } from '../../../shared/hosted-review'
import type { Repo } from '../../../shared/repo-types'

export function readHostedReviewForRepo(
  repo: Repo,
  query: Omit<HostedReviewForBranchArgs, 'repoPath' | 'repoId' | 'repoOwnerExecutionHostId'>
): Promise<HostedReviewInfo | null> {
  const args = { ...query, repoPath: repo.path, repoId: repo.id }
  const target = hostedReviewRepoOwnerTarget(repo)
  return target.kind === 'environment'
    ? callRuntimeRpc<HostedReviewInfo | null>(
        target,
        'hostedReview.forBranch',
        { repo: repo.id, ...args },
        { timeoutMs: 30_000 }
      )
    : callRuntimeRpc<HostedReviewInfo | null>(target, 'hostedReview.forBranch', {
        ...query,
        ...localHostedReviewRepoParams(repo, args)
      })
}
