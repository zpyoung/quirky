import { ipcMain } from 'electron'
import { resolve } from 'node:path'
import { getRepoExecutionHostId } from '../../shared/execution-host'
import type {
  GitHubPRRefreshCandidate,
  GitHubPRRefreshEnqueueResult,
  GitHubPRRefreshReason,
  PRRefreshOutcome
} from '../../shared/github/pull-request-refresh-types'
import type { Repo } from '../../shared/repo-types'
import { getPRForBranch, type GitHubPRBranchLookupOptions } from '../github/client'
import { getPRBody } from '../github/pr-body'
import {
  addPRRefreshOutcomeObserver,
  clearVisiblePRRefreshWindow,
  enqueuePRRefresh,
  refreshPRNow,
  reportVisiblePRRefreshCandidates,
  setPRRefreshOutcomeObserver,
  setPRRefreshRegistrationCheck
} from '../github/pr-refresh-coordinator'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { StatsCollector } from '../stats/collector'
import {
  applyRegisteredRepoToPRRefreshCandidate,
  assertRegisteredGitHubRepo,
  assertRegisteredPRRefreshCandidateRepo,
  getGitHubLocalGitOptionArgs,
  getGitHubRepoConnectionId,
  isPRRefreshCandidateRegistered,
  validateAutomaticPRRefreshCandidate
} from './github-repo-routing'

const visibilityCleanupRegistered = new Set<number>()

export type PRRefreshIssueLinker = Pick<QuirkyRuntimeService, 'observeIssuePullRequest'>

export function registerGitHubPRRefreshHandlers(
  store: Store,
  stats: StatsCollector,
  issues?: PRRefreshIssueLinker
): void {
  function recordPRIfNeeded(repo: Repo, outcome: PRRefreshOutcome): void {
    if (outcome.kind === 'found' && !stats.hasCountedPR(outcome.pr.url)) {
      stats.record({
        type: 'pr_created',
        at: Date.now(),
        repoId: repo.id,
        meta: { prNumber: outcome.pr.number, prUrl: outcome.pr.url }
      })
    }
  }

  setPRRefreshOutcomeObserver((candidate, outcome) => {
    const repo =
      store.getRepos().find((entry) => entry.id === candidate.repoId) ??
      store.getRepos().find((entry) => resolve(entry.path) === resolve(candidate.repoPath))
    if (repo) {
      recordPRIfNeeded(repo, outcome)
    }
  })
  if (issues) {
    addPRRefreshOutcomeObserver((candidate, outcome) => {
      if (
        outcome.kind !== 'found' ||
        !candidate.worktreeId ||
        !isPRRefreshCandidateRegistered(candidate, store.getRepos())
      ) {
        return
      }
      const { pr } = outcome
      void issues.observeIssuePullRequest({
        worktreeId: candidate.worktreeId,
        worktreeHost: getRepoExecutionHostId(candidate),
        pr,
        linkedPRUrl: candidate.linkedPRUrl,
        currentHeadOid: candidate.currentHeadOid ?? null,
        fetchBody: () =>
          getPRBody(
            candidate.repoPath,
            pr.number,
            pr.prRepo,
            candidate.connectionId,
            candidate.localGitOptions
          )
      })
    })
  }
  setPRRefreshRegistrationCheck((candidate) =>
    isPRRefreshCandidateRegistered(candidate, store.getRepos())
  )

  ipcMain.handle(
    'gh:prForBranch',
    async (
      _event,
      args: {
        repoPath: string
        branch: string
        linkedPRNumber?: number | null
        linkedPRUrl?: string
        fallbackPRNumber?: number | null
        acceptMergedFallbackPR?: boolean
        currentHeadOid?: string | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const localGitOptions = getGitHubLocalGitOptionArgs(store, repo)[0]
      const hostedReviewOptions = localGitOptions
        ? { localGitExecOptions: localGitOptions }
        : undefined
      const currentHeadOid =
        typeof args.currentHeadOid === 'string' && args.currentHeadOid.trim().length > 0
          ? args.currentHeadOid.trim()
          : null
      const lookupOptions: GitHubPRBranchLookupOptions | undefined = hostedReviewOptions
        ? { ...hostedReviewOptions }
        : args.acceptMergedFallbackPR === true ||
            currentHeadOid !== null ||
            args.linkedPRUrl !== undefined
          ? {}
          : undefined
      if (lookupOptions && args.acceptMergedFallbackPR === true) {
        lookupOptions.acceptMergedFallbackPR = true
      }
      if (lookupOptions && currentHeadOid !== null) {
        lookupOptions.currentHeadOid = currentHeadOid
      }
      if (lookupOptions && args.linkedPRUrl !== undefined) {
        lookupOptions.linkedPRUrl = args.linkedPRUrl
      }
      const lookupOptionArgs: [] | [GitHubPRBranchLookupOptions] = lookupOptions
        ? [lookupOptions]
        : []
      const pr = await getPRForBranch(
        repo.path,
        args.branch,
        args.linkedPRNumber ?? null,
        getGitHubRepoConnectionId(repo),
        args.linkedPRNumber == null ? (args.fallbackPRNumber ?? null) : null,
        ...lookupOptionArgs
      )
      if (pr && !stats.hasCountedPR(pr.url)) {
        stats.record({
          type: 'pr_created',
          at: Date.now(),
          repoId: repo.id,
          meta: { prNumber: pr.number, prUrl: pr.url }
        })
      }
      return pr
    }
  )

  ipcMain.handle(
    'gh:refreshPRNow',
    async (
      _event,
      args: { candidate: GitHubPRRefreshCandidate; reason?: GitHubPRRefreshReason }
    ) => {
      const repo = assertRegisteredPRRefreshCandidateRepo(args.candidate, store)
      const outcome = await refreshPRNow(
        applyRegisteredRepoToPRRefreshCandidate(store, repo, args.candidate),
        args.reason
      )
      recordPRIfNeeded(repo, outcome)
      return outcome
    }
  )

  ipcMain.handle(
    'gh:enqueuePRRefresh',
    (
      event,
      args: {
        candidate: GitHubPRRefreshCandidate
        reason: GitHubPRRefreshReason
        priority?: number
      }
    ): GitHubPRRefreshEnqueueResult => {
      const validation = validateAutomaticPRRefreshCandidate(args.candidate, store)
      if (validation.kind === 'skipped') {
        return validation.result
      }
      enqueuePRRefresh(validation.candidate, args.reason, args.priority ?? 0, event?.sender?.id)
      return { kind: 'queued' }
    }
  )

  ipcMain.handle(
    'gh:reportVisiblePRRefreshCandidates',
    (event, args: { candidates: GitHubPRRefreshCandidate[]; generation: number }) => {
      const senderId = event.sender.id
      if (!visibilityCleanupRegistered.has(senderId)) {
        visibilityCleanupRegistered.add(senderId)
        event.sender.once('destroyed', () => {
          visibilityCleanupRegistered.delete(senderId)
          clearVisiblePRRefreshWindow(senderId)
        })
      }
      const candidates: GitHubPRRefreshCandidate[] = []
      const repos = store.getRepos()
      for (const candidate of args.candidates) {
        const validation = validateAutomaticPRRefreshCandidate(candidate, store, repos)
        if (validation.kind === 'ok') {
          candidates.push(validation.candidate)
        }
      }
      reportVisiblePRRefreshCandidates(candidates, args.generation, senderId)
      return true
    }
  )
}
