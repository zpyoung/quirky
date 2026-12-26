// What CI says about the checks a repository leaves to it, read for one commit.

import type { CheckStatus } from '../../../packages/plugin-sdk/check-results'
import type { PRCheckDetail } from '../../../shared/github/check-types'
import { gitLabPipelineJobsToPRChecks } from '../../../shared/gitlab-pipeline-checks'
import type { ChatReviewLink } from '../../../shared/native-chat-review'
import { parseGitLabIssueOrMRLink } from '../../../shared/new-workspace/gitlab-links'
import { classifyCheckOutcome } from '../../../shared/provider-check-summary'
import { getPRChecksViaRestFallback } from '../../github/client/check/get-pr-checks'
import { resolveGitHubRepoExecution } from '../../github/github-api-repository'
import { getCommitPipelineJobs } from '../../gitlab/commit-pipeline-jobs'

export type ReadCiChecks = (
  directory: string,
  review: ChatReviewLink,
  head: string
) => Promise<readonly PRCheckDetail[] | null>

export const readProviderChecks: ReadCiChecks = async (directory, review, head) => {
  if (review.provider === 'gitlab') {
    const link = parseGitLabIssueOrMRLink(review.url)
    const jobs = link && (await getCommitPipelineJobs(directory, link.slug, link.number, head))
    return jobs && gitLabPipelineJobsToPRChecks(jobs)
  }
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(directory, review.slug)
  // Read by commit, since the generic lookup can answer for the pull request's newer head.
  return ownerRepo ? getPRChecksViaRestFallback(ownerRepo, head, ghOptions) : null
}

type CiOutcome = {
  status: CheckStatus
  reason: string | null
  url: string | null
  /** When the first run began; null when CI doesn't say. */
  startedAt: number | null
  /** The provider run and check in it that this outcome came from; null when CI names none. */
  runId: string | null
  checkRunId: string | null
}

function statusOf(check: PRCheckDetail): CheckStatus {
  if (check.conclusion === 'cancelled') {
    return 'canceled'
  }
  // A skipped job did not look at these changes, whatever a merge rule makes of it.
  if (check.conclusion === 'skipped' || check.conclusion === 'neutral') {
    return 'skipped'
  }
  const outcome = classifyCheckOutcome(check)
  return outcome === 'neutral' ? 'unavailable' : outcome
}

const WORST_FIRST: readonly CheckStatus[] = [
  'failed',
  'canceled',
  'pending',
  'unavailable',
  'skipped',
  'passed'
]

function named(pattern: string): (check: PRCheckDetail) => boolean {
  const parts = pattern.split('*').map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
  const matcher = new RegExp(`^${parts.join('.*')}$`)
  return ({ name }) => matcher.test(name)
}

/** One outcome for every CI check `patterns` name: the worst, and missing when any never ran. */
export function ciOutcome(
  patterns: readonly string[],
  checks: readonly PRCheckDetail[]
): CiOutcome {
  const groups = patterns.map((pattern) => checks.filter(named(pattern)))
  const all = groups.flat()
  const starts = all.map(({ startedAt }) => (startedAt ? Date.parse(startedAt) : Number.NaN))
  const startedAt = starts.length > 0 && !starts.some(Number.isNaN) ? Math.min(...starts) : null
  const worst = WORST_FIRST.find((status) => all.some((check) => statusOf(check) === status))
  const url = all.find((check) => statusOf(check) === worst)?.url ?? null
  const isNamed = (check: PRCheckDetail): boolean =>
    check.workflowRunId !== undefined ||
    check.checkRunId !== undefined ||
    check.gitlabJobId !== undefined
  const namedCheck =
    all.find((check) => isNamed(check) && statusOf(check) === worst) ?? all.find(isNamed)
  const runId = namedCheck?.workflowRunId !== undefined ? String(namedCheck.workflowRunId) : null
  const checkRunId =
    namedCheck?.checkRunId !== undefined
      ? String(namedCheck.checkRunId)
      : namedCheck?.gitlabJobId !== undefined
        ? String(namedCheck.gitlabJobId)
        : null
  if (worst !== 'failed' && groups.some((group) => group.length === 0)) {
    // CI adds its jobs as it goes, so one is only missing once the others are done.
    const running = checks.some((check) => statusOf(check) === 'pending')
    return {
      status: running ? 'pending' : 'unavailable',
      reason: running ? null : 'ci_check_missing',
      url,
      startedAt,
      runId,
      checkRunId
    }
  }
  return { status: worst ?? 'unavailable', reason: null, url, startedAt, runId, checkRunId }
}
