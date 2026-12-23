import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host'
import { getGitHubPRCacheKey } from '../../shared/github/github-cache-key'
import { buildGitHubRepoUrl } from '../../shared/github/links'
import type { GitHubOwnerRepo } from '../../shared/github/pull-request-types'
import { isFolderRepo } from '../../shared/repo-kind'
import type { Repo } from '../../shared/repo-types'
import { getWorktreeGitHubPRUrl } from '../../shared/worktree/github-linked-item-url'
import type { Worktree } from '../../shared/worktree/types'
import { getLocalProjectGhExecOptions } from '../project-runtime-git-options'
import { getPRForBranchOutcome } from './client'
import { resolveGitHubApiRepository } from './github-api-repository'
import { observePRRefreshOutcome } from './pr-refresh-observers'

type ReviewWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'hostId' | 'isBare' | 'branch' | 'linkedItems' | 'linkedWorkItem'
>

/** Refreshes a manually merged PR for its workspaces, even when no PR sidebar is polling. */
export async function observeMergedPullRequest(
  repo: Repo,
  prNumber: number,
  prRepo: GitHubOwnerRepo | null | undefined,
  listWorktrees: () => Promise<readonly ReviewWorktree[]>
): Promise<void> {
  if (isFolderRepo(repo)) {
    return
  }
  const executionHostId = getRepoExecutionHostId(repo)
  const worktrees = (await listWorktrees()).filter(
    (tree) =>
      tree.repoId === repo.id &&
      (tree.hostId ?? LOCAL_EXECUTION_HOST_ID) === executionHostId &&
      !tree.isBare
  )
  if (!worktrees.length) {
    return
  }
  const connectionId = getRepoRoutingConnectionId(repo)
  const localGitOptions = getLocalProjectGhExecOptions(repo)
  const repository = await resolveGitHubApiRepository(
    repo.path,
    prRepo,
    connectionId,
    localGitOptions
  )
  const repoUrl = buildGitHubRepoUrl(repository)
  if (!repoUrl) {
    return
  }
  const linkedPRUrl = `${repoUrl}/pull/${prNumber}`
  const outcome = await getPRForBranchOutcome(repo.path, '', prNumber, connectionId, null, {
    localGitExecOptions: { ...localGitOptions, admissionTier: 'interactive' },
    linkedPRUrl
  })
  if (outcome.kind !== 'found') {
    return
  }
  for (const tree of worktrees) {
    const savedUrl = getWorktreeGitHubPRUrl(tree, prNumber)
    const branch = tree.branch.replace(/^refs\/heads\//, '')
    const matches = savedUrl
      ? savedUrl.toLowerCase() === linkedPRUrl.toLowerCase()
      : Boolean(branch && branch === outcome.pr.headRefName)
    if (!matches) {
      continue
    }
    observePRRefreshOutcome(
      {
        repoId: repo.id,
        repoPath: repo.path,
        repoKind: 'git',
        worktreeId: tree.id,
        branch,
        cacheKey: getGitHubPRCacheKey(
          repo.path,
          repo.id,
          branch,
          null,
          connectionId,
          executionHostId,
          true
        ),
        linkedPRNumber: prNumber,
        linkedPRUrl,
        connectionId,
        executionHostId,
        localGitOptions
      },
      outcome
    )
  }
}
