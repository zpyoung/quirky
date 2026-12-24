import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host'
import { getGitHubPRCacheKey } from '../../shared/github/github-cache-key'
import { buildGitHubRepoUrl } from '../../shared/github/links'
import type { PRRefreshOutcome } from '../../shared/github/pull-request-refresh-types'
import type { GitHubOwnerRepo } from '../../shared/github/pull-request-types'
import { isFolderRepo } from '../../shared/repo-kind'
import type { Repo } from '../../shared/repo-types'
import type { GitAdmissionTier } from '../../shared/rpc-contract/git-admission-tier-params'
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

/** Reads one pull request of `repo` by number, whatever its branch; null when its GitHub repo is unknown. */
export async function readPullRequestByNumber(
  repo: Repo,
  prNumber: number,
  prRepo: GitHubOwnerRepo | null | undefined,
  admissionTier: GitAdmissionTier
): Promise<{ outcome: PRRefreshOutcome; linkedPRUrl: string } | null> {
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
    return null
  }
  const linkedPRUrl = `${repoUrl}/pull/${prNumber}`
  const outcome = await getPRForBranchOutcome(repo.path, '', prNumber, connectionId, null, {
    localGitExecOptions: { ...localGitOptions, admissionTier },
    linkedPRUrl
  })
  return { outcome, linkedPRUrl }
}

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
  const read = await readPullRequestByNumber(repo, prNumber, prRepo, 'interactive')
  if (!read || read.outcome.kind !== 'found') {
    return
  }
  const { outcome, linkedPRUrl } = read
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
