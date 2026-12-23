import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import type { GitLabProjectRef } from '../../../../shared/gitlab-types'
import type { Repo } from '../../../../shared/repo-types'
import { gitLabApiFor } from '@/runtime/gitlab-owner-api'
import type { GitLabApi } from '@/runtime/gitlab-api-contract'

export function markGitLabHostedReviewReadyForReview(args: {
  repo: Repo
  mrNumber: number
  projectRef?: GitLabProjectRef | null
}): ReturnType<GitLabApi['updateMR']> {
  return gitLabApiFor({
    repoPath: args.repo.path,
    repoOwnerExecutionHostId: getRepoExecutionHostId(args.repo)
  }).updateMR({
    repoPath: args.repo.path,
    repoId: args.repo.id,
    iid: args.mrNumber,
    projectRef: args.projectRef,
    updates: { readyForReview: true }
  })
}
