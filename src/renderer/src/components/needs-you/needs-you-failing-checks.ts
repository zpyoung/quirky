import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getParentPrChecksRefreshCandidates,
  runLimitedParentPrChecksRefreshes
} from '@/components/right-sidebar/parent-pr-checks-refresh'
import { buildParentPrChecksRows } from '@/components/right-sidebar/parent-pr-checks-rows'
import { useAppStore } from '@/store'
import { getIndexedAllWorktrees } from '@/store/worktree-repo-index'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import type { AppState } from '@/store/types'
import type { GitHubRepositoryIdentity } from '../../../../shared/github/pull-request-types'
import type { PRCheckDetail, PRCheckRunDetails } from '../../../../shared/github/check-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { getBrokenChecks, getCheckDetailsPromptKey } from '../../../../shared/pr-checks-fix-prompt'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'

const MAX_CHECKS_WITH_ERROR_LINE = 5
const ERROR_LINE_MAX = 240
const ERROR_LINE_PATTERN = /\b(error|failed|failure|fatal|exception|panic)\b/i

/** One failing check of the PR an update is about, with the first error line when it is known. */
export type NeedsYouFailingCheck = {
  key: string
  name: string
  errorLine: string | null
}

function firstLine(text: string | null | undefined): string | null {
  const line = text?.split('\n').find((candidate) => candidate.trim() !== '')
  return line === undefined ? null : line.trim().slice(0, ERROR_LINE_MAX)
}

/** The first line that says why a check failed: an annotation first, else the first error in a job log. */
export function firstErrorLineOf(details: PRCheckRunDetails | null): string | null {
  if (details === null) {
    return null
  }
  const annotation =
    details.annotations.find((candidate) => candidate.annotationLevel === 'failure') ??
    details.annotations[0]
  const fromAnnotation = firstLine(annotation?.message)
  if (fromAnnotation !== null) {
    return fromAnnotation
  }
  for (const job of details.jobs) {
    const logLine = job.logTail?.split('\n').find((candidate) => ERROR_LINE_PATTERN.test(candidate))
    if (logLine !== undefined) {
      return firstLine(logLine)
    }
  }
  return null
}

/** The worktree an update came from on the host that reported it, or null when this window lacks it. */
export function worktreeOfEntry(
  worktreesByRepo: AppState['worktreesByRepo'],
  entry: Pick<NeedsYouEntry, 'host' | 'item'>
): Worktree | null {
  const worktreeId = entry.item.origin?.worktreeId ?? entry.item.source.worktreeId
  if (worktreeId === undefined || worktreeId === null) {
    return null
  }
  return (
    getIndexedAllWorktrees(worktreesByRepo).find(
      (candidate) =>
        candidate.id === worktreeId &&
        (candidate.hostId ?? LOCAL_EXECUTION_HOST_ID) === entry.host.hostKey
    ) ?? null
  )
}

type FailingChecksSource = {
  checks: readonly PRCheckDetail[]
  hasCachedChecks: boolean
  worktree: Worktree
  repo: Repo
  prRepo: GitHubRepositoryIdentity | null
  repoId: string
  repoPath: string
}

function checkIdentity(check: PRCheckDetail, index: number): string {
  return getCheckDetailsPromptKey(check, index)
}

/**
 * The failing checks of the update's PR, read from the same caches the right sidebar's PR checks
 * rows use, with each check's first error line once its details load. When the caches hold no
 * checks for the PR, the PR's checks are requested through the same refresh path as that panel;
 * the result stays empty if that returns nothing. Nothing is fetched until `enabled`, so collapsed
 * rows cost nothing.
 */
export function useNeedsYouFailingChecks(
  entry: NeedsYouEntry,
  enabled: boolean
): readonly NeedsYouFailingCheck[] {
  const worktreesByRepo = useAppStore((state) => state.worktreesByRepo)
  const repos = useAppStore((state) => state.repos)
  const settings = useAppStore((state) => state.settings)
  const hostedReviewCache = useAppStore((state) => state.hostedReviewCache)
  const prCache = useAppStore((state) => state.prCache)
  const checksCache = useAppStore((state) => state.checksCache)
  const fetchPRCheckDetails = useAppStore((state) => state.fetchPRCheckDetails)
  const fetchHostedReviewForBranch = useAppStore((state) => state.fetchHostedReviewForBranch)
  const fetchPRChecks = useAppStore((state) => state.fetchPRChecks)
  const [errorLines, setErrorLines] = useState<ReadonlyMap<string, string | null>>(new Map())

  const source = useMemo((): FailingChecksSource | null => {
    if (!enabled) {
      return null
    }
    const worktree = worktreeOfEntry(worktreesByRepo, entry)
    const repo = repos.find((candidate) => candidate.id === worktree?.repoId)
    if (!worktree || !repo) {
      return null
    }
    const row = buildParentPrChecksRows({
      worktrees: [worktree],
      repoById: new Map([[repo.id, repo]]),
      settings,
      hostedReviewCache,
      prCache,
      checksCache
    })[0]
    if (!row) {
      return null
    }
    return {
      checks: getBrokenChecks(row.checks),
      hasCachedChecks: row.checks.length > 0,
      worktree,
      repo,
      prRepo: row.githubRepository ?? null,
      repoId: repo.id,
      repoPath: repo.path
    }
  }, [enabled, entry, worktreesByRepo, repos, settings, hostedReviewCache, prCache, checksCache])

  const sourceRef = useRef(source)
  sourceRef.current = source

  const needsChecksFetch = source !== null && !source.hasCachedChecks
  const fetchTargetId = source ? `${source.repoId}:${source.worktree.id}` : ''
  useEffect(() => {
    const source = sourceRef.current
    if (!needsChecksFetch || source === null) {
      return
    }
    const candidates = getParentPrChecksRefreshCandidates({
      worktrees: [source.worktree],
      repos: [source.repo]
    })
    if (candidates.length === 0) {
      return
    }
    void runLimitedParentPrChecksRefreshes({
      candidates,
      fetchHostedReviewForBranch,
      fetchPRChecks
    })
  }, [needsChecksFetch, fetchTargetId, fetchHostedReviewForBranch, fetchPRChecks])

  const identities = source?.checks.map(checkIdentity).join('\n') ?? ''
  useEffect(() => {
    const source = sourceRef.current
    if (source === null) {
      return
    }
    let cancelled = false
    source.checks.slice(0, MAX_CHECKS_WITH_ERROR_LINE).forEach((check, index) => {
      void fetchPRCheckDetails(
        source.repoPath,
        {
          checkRunId: check.checkRunId,
          workflowRunId: check.workflowRunId,
          checkName: check.name,
          url: check.url,
          prRepo: source.prRepo
        },
        { repoId: source.repoId }
      ).then(
        (details) => {
          if (!cancelled) {
            setErrorLines((current) =>
              new Map(current).set(checkIdentity(check, index), firstErrorLineOf(details))
            )
          }
        },
        () => undefined
      )
    })
    return () => {
      cancelled = true
    }
  }, [identities, fetchPRCheckDetails])

  return useMemo(
    () =>
      (source?.checks ?? []).map((check, index) => {
        const key = checkIdentity(check, index)
        return { key, name: check.name, errorLine: errorLines.get(key) ?? null }
      }),
    [source, errorLines]
  )
}
