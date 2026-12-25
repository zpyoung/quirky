import type { Repo } from '../../../../../shared/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { getWorktreeGitIdentityDisplay } from '../../../../../shared/worktree/git-identity-display'
import { getGitHubPRCacheKey } from '../../../../../shared/github/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review-cache-identity'
import type { AppState } from '@/store/types'
import {
  isHiddenByReviewFilters,
  resolveWorkspaceReview,
  type WorkspaceReviewFilterFlags
} from '../../../../../shared/sidebar-list/workspace-review-resolution'

export type WorkspaceReviewFilterContext = WorkspaceReviewFilterFlags & {
  prCache: AppState['prCache'] | null
  hostedReviewCache: AppState['hostedReviewCache'] | null
}

/** The cached review and PR entries a worktree's check status reads from; undefined without a branch. */
export function getWorkspaceReviewCacheEntries(
  worktree: Worktree,
  repo: Repo,
  context: Pick<WorkspaceReviewFilterContext, 'prCache' | 'hostedReviewCache'>
) {
  const branch = getWorktreeGitIdentityDisplay(worktree)
  const branchName = branch?.kind === 'branch' ? branch.branchName : ''
  if (!branchName) {
    return undefined
  }
  const hostedKey = getHostedReviewCacheKey(
    repo.path,
    branchName,
    null,
    repo.id,
    repo.connectionId,
    repo.executionHostId,
    true
  )
  const prKey = getGitHubPRCacheKey(
    repo.path,
    repo.id,
    branchName,
    null,
    repo.connectionId,
    repo.executionHostId,
    true
  )
  return {
    hostedReviewEntry: context.hostedReviewCache?.[hostedKey],
    prCacheEntry: context.prCache?.[prKey]
  }
}

export function createReviewFilterPredicate(
  context: WorkspaceReviewFilterContext | undefined,
  repoMap: Map<string, Repo>
): ((worktree: Worktree) => boolean) | null {
  if (!context || (!context.hideCompletedReviewWorkspaces && !context.hidePassingCheckWorkspaces)) {
    return null
  }
  return (worktree) => {
    const repo = repoMap.get(worktree.repoId)
    if (!repo) {
      return true
    }
    const entries = getWorkspaceReviewCacheEntries(worktree, repo, context)
    if (!entries) {
      return true
    }
    return !isHiddenByReviewFilters(
      resolveWorkspaceReview(worktree, entries.hostedReviewEntry, entries.prCacheEntry),
      context
    )
  }
}

export function filterWorktreesByReview(
  worktrees: Worktree[],
  context: WorkspaceReviewFilterContext | undefined,
  repoMap: Map<string, Repo>
): Worktree[] {
  const keep = createReviewFilterPredicate(context, repoMap)
  return keep ? worktrees.filter(keep) : worktrees
}
