import { getRepoExecutionHostId } from '../../shared/execution-host'
import type { GitHubPRRefreshCandidate } from '../../shared/github/pull-request-refresh-types'
import { isGitRepoKind } from '../../shared/repo-kind'
import { getWorktreeGitHubPRUrl } from '../../shared/worktree/github-linked-item-url'
import type { Worktree } from '../../shared/worktree/types'
import type { Repo } from '../../shared/repo-types'
import { getStoredRepoSshConnectionId } from '../repo-execution-host'
import { getPRForBranchOutcome } from '../github/client'
import { resolveGitHubApiRepositoryCandidates } from '../github/github-api-repository'
import { linkedPRUrlRepository } from '../github/client/pull-request-lookup-candidates'
import { getPRBody } from '../github/pr-body'
import { prRefreshRateLimitPausedUntil } from '../github/pr-refresh-rate-limit-gate'
import type { HostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import type { ObservedPullRequest } from './pr-issue-linking'

const FIRST_POLL_MS = 30_000
const POLL_INTERVAL_MS = 120_000
const MAX_LOOKUPS_PER_POLL = 8

type IssuePullRequestCandidate = GitHubPRRefreshCandidate & {
  worktreeId: string
  suppressedPRNumber?: number | null
  localGitOptions?: HostedReviewLocalGitOptions
}

export function issuePullRequestCandidate(
  repo: Repo,
  worktree: Worktree,
  localGitOptions: HostedReviewLocalGitOptions | undefined
): IssuePullRequestCandidate | null {
  if (!isGitRepoKind(repo) || worktree.isBare || worktree.prunable || worktree.removalError) {
    return null
  }
  if (!worktree.branch && worktree.linkedPR === null) {
    return null
  }
  return {
    cacheKey: worktree.id,
    worktreeId: worktree.id,
    repoId: repo.id,
    repoPath: repo.path,
    repoKind: 'git',
    executionHostId: getRepoExecutionHostId(repo),
    connectionId: getStoredRepoSshConnectionId(repo),
    branch: worktree.branch,
    linkedPRNumber: worktree.linkedPR,
    linkedPRUrl: getWorktreeGitHubPRUrl(worktree, worktree.linkedPR),
    currentHeadOid: worktree.head,
    suppressedPRNumber: worktree.suppressedGitHubPR,
    localGitOptions
  }
}

export async function lookupIssuePullRequest(
  candidate: IssuePullRequestCandidate,
  signal: AbortSignal
): Promise<ObservedPullRequest | null> {
  const paused = await prRefreshRateLimitPausedUntil(candidate, false)
  if (paused !== null || signal.aborted) {
    return null
  }
  const { currentHeadOid, linkedPRUrl, localGitOptions } = candidate
  if (
    linkedPRUrl &&
    !(await linkedPRUrlRepository(
      candidate.repoPath,
      linkedPRUrl,
      candidate.linkedPRNumber,
      candidate.connectionId,
      localGitOptions ?? {}
    ))
  ) {
    return null
  }
  const repositories = await resolveGitHubApiRepositoryCandidates(
    candidate.repoPath,
    candidate.connectionId,
    localGitOptions
  )
  if (repositories.candidates.length === 0 || signal.aborted) {
    return null
  }
  const outcome = await getPRForBranchOutcome(
    candidate.repoPath,
    candidate.branch,
    candidate.linkedPRNumber,
    candidate.connectionId,
    null,
    { currentHeadOid, linkedPRUrl, localGitExecOptions: localGitOptions }
  )
  if (outcome.kind !== 'found') {
    return null
  }
  const { pr } = outcome
  if (pr.number === candidate.suppressedPRNumber) {
    return null
  }
  return {
    worktreeId: candidate.worktreeId,
    worktreeHost: getRepoExecutionHostId(candidate),
    pr,
    linkedPRUrl,
    currentHeadOid: currentHeadOid ?? null,
    fetchBody: () =>
      getPRBody(candidate.repoPath, pr.number, pr.prRepo, candidate.connectionId, localGitOptions)
  }
}

export function startIssuePullRequestPolling(deps: {
  candidates: () => Promise<readonly IssuePullRequestCandidate[]>
  lookup: typeof lookupIssuePullRequest
  observe: (observation: ObservedPullRequest) => Promise<void>
}): () => void {
  const controller = new AbortController()
  let cursor = 0
  let timer: ReturnType<typeof setTimeout>
  const poll = async (): Promise<void> => {
    try {
      const candidates = await deps.candidates()
      const count = Math.min(candidates.length, MAX_LOOKUPS_PER_POLL)
      for (let index = 0; index < count && !controller.signal.aborted; index++) {
        cursor %= candidates.length
        const candidate = candidates[cursor++]
        try {
          const observation = await deps.lookup(candidate, controller.signal)
          if (observation && !controller.signal.aborted) {
            await deps.observe(observation)
          }
        } catch (error) {
          console.error('[issues] pull request poll failed', error)
        }
      }
    } catch (error) {
      console.error('[issues] could not list pull request poll candidates', error)
    } finally {
      if (!controller.signal.aborted) {
        timer = setTimeout(() => void poll(), POLL_INTERVAL_MS).unref()
      }
    }
  }
  timer = setTimeout(() => void poll(), FIRST_POLL_MS).unref()
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}
