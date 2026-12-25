import type { Repo } from '../../shared/repo-types'
import type { Worktree } from '../../shared/worktree/types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import { getGitHubPRCacheKeyCandidates } from '../../shared/github/github-cache-key'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../shared/sidebar-list/workspace-review-facts'
import type { WorkspaceCleanupBlocker } from '../../shared/workspace-cleanup'
import { getWorkItemByOwnerRepo } from '../github/client/fetch/get-work-item'
import { ownerRepoFromPullRequestUrl } from '../github/client/github-exec-scope'
import { getLocalProjectGhExecOptions } from '../project-runtime-git-options'
import {
  resolveWorkspaceCleanupWorktreeGitRoute,
  type WorkspaceCleanupGitRoute
} from './workspace-cleanup-git-route'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

/** Rechecks a cached open GitHub review before it can keep a workspace; failures stay protected. */
export async function readWorkspaceCleanupReviewState(args: {
  repo: Repo
  worktree: Worktree
  route: WorkspaceCleanupGitRoute
  prCache: PRCacheView<PRInfo>
  signal?: AbortSignal
}): Promise<{ prCache: PRCacheView<PRInfo>; blocker?: WorkspaceCleanupBlocker }> {
  const { repo, worktree, route, prCache, signal } = args
  const cached = readWorkspaceReviewPR(worktree, repo, prCache)
  if (!cached || (cached.state !== 'open' && cached.state !== 'draft')) {
    return { prCache }
  }
  const repository = cached.prRepo ?? ownerRepoFromPullRequestUrl(cached.url)
  if (
    !repository ||
    resolveWorkspaceCleanupWorktreeGitRoute(route, worktree, repo).kind !== 'local'
  ) {
    return { prCache, blocker: 'pr-state-unknown' }
  }
  try {
    const item = await withWorkspaceCleanupTimeout(
      (signal) =>
        getWorkItemByOwnerRepo(
          repo.path,
          repository,
          cached.number,
          'pr',
          null,
          { ...getLocalProjectGhExecOptions(repo), admissionTier: 'background' },
          signal
        ),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking pull request state.',
      signal
    )
    if (!item || item.type !== 'pr' || item.number !== cached.number) {
      return { prCache, blocker: 'pr-state-unknown' }
    }
    const fresh: PRInfo = {
      ...cached,
      state: item.state,
      headSha: item.headSha,
      confirmedContainedHeadOid: undefined
    }
    const branch = worktree.branch.replace(/^refs\/heads\//, '')
    return {
      prCache: { ...prCache, [getGitHubPRCacheKeyCandidates(repo, branch)[0]]: { data: fresh } },
      ...(item.state === 'open' || item.state === 'draft' ? { blocker: 'open-pr' as const } : {})
    }
  } catch {
    throwIfWorkspaceCleanupScanAborted(signal)
    return { prCache, blocker: 'pr-state-unknown' }
  }
}
