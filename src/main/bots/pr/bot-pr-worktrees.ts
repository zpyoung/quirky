import { getGitHubPRCacheKeyCandidates } from '../../../shared/github/github-cache-key'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspace-worktree'
import { isFolderRepo } from '../../../shared/repo-kind'
import type { Repo } from '../../../shared/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'

/** A registered repo the PR channel may read: a git repo on this computer, never a folder. */
export type BotPRRepo = Pick<Repo, 'id' | 'path' | 'kind' | 'connectionId' | 'executionHostId'>

/** One local git worktree as the PR channel sees it. */
export type BotPRWorktree = {
  id: string
  repoId: string
  path: string
  branch: string
  isMainWorktree: boolean
  lastActivityAt: number
  /** The PR linked when the worktree was created; a PR opened later has none. */
  linkedPRNumber: number | null
  /** The PR the window's PR cache last saw on this branch. */
  cachedPR: Pick<PRInfo, 'number' | 'state' | 'url' | 'authorLogin'> | null
  cacheKey: string
}

/** Whether the PR channel may read this repo: a local git repo, not a folder or a remote host's. */
export function isLocalGitRepo(repo: {
  id: string
  kind?: Repo['kind']
  connectionId?: string | null
  executionHostId?: string | null
}): boolean {
  return (
    !isFolderRepo(repo) &&
    projectGroupIdFromRepoId(repo.id) === null &&
    !repo.connectionId &&
    (repo.executionHostId == null || repo.executionHostId === LOCAL_EXECUTION_HOST_ID)
  )
}

/**
 * The local git worktrees with a branch, each with its cached PR, as `worktree.ps` reads it.
 * Archived and bare worktrees, folder workspaces and remote-host repos are left out.
 */
export function botPRWorktrees(
  worktrees: readonly Worktree[],
  repos: readonly BotPRRepo[],
  prCache: PRCacheView<PRInfo> | null
): BotPRWorktree[] {
  const reposById = new Map(repos.filter(isLocalGitRepo).map((repo) => [repo.id, repo]))
  return worktrees.flatMap((worktree) => {
    const repo = reposById.get(worktree.repoId)
    const branch = worktree.branch.replace(/^refs\/heads\//, '')
    const remoteHost = worktree.hostId != null && worktree.hostId !== LOCAL_EXECUTION_HOST_ID
    if (repo === undefined || remoteHost || worktree.isArchived || worktree.isBare || !branch) {
      return []
    }
    const cached = prCache === null ? null : readWorkspaceReviewPR(worktree, repo, prCache)
    return [
      {
        id: worktree.id,
        repoId: repo.id,
        path: worktree.path,
        branch,
        isMainWorktree: worktree.isMainWorktree,
        lastActivityAt: worktree.lastActivityAt,
        linkedPRNumber: worktree.linkedPR,
        cachedPR:
          cached === null
            ? null
            : {
                number: cached.number,
                state: cached.state,
                url: cached.url,
                authorLogin: cached.authorLogin
              },
        cacheKey: getGitHubPRCacheKeyCandidates(repo, branch)[0]
      }
    ]
  })
}
