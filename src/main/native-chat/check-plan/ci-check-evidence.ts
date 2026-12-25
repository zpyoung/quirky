// What CI says about the checks a repository leaves to it, read for one commit.

import type { CheckStatus } from '../../../packages/plugin-sdk/check-results'
import type { PRCheckDetail } from '../../../shared/github/check-types'
import type { ChatReviewLink } from '../../../shared/native-chat-review'
import { classifyCheckOutcome } from '../../../shared/provider-check-summary'
import { getPRChecksViaRestFallback } from '../../github/client/check/get-pr-checks'
import { resolveGitHubRepoExecution } from '../../github/github-api-repository'

export type GitHubReview = Extract<ChatReviewLink, { provider: 'github' }>
export type ReadCiChecks = (
  directory: string,
  review: GitHubReview,
  head: string
) => Promise<readonly PRCheckDetail[] | null>

export const readGitHubChecks: ReadCiChecks = async (directory, review, head) => {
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
  if (worst !== 'failed' && groups.some((group) => group.length === 0)) {
    // CI adds its jobs as it goes, so one is only missing once the others are done.
    const running = checks.some((check) => statusOf(check) === 'pending')
    return {
      status: running ? 'pending' : 'unavailable',
      reason: running ? null : 'ci_check_missing',
      url,
      startedAt
    }
  }
  return { status: worst ?? 'unavailable', reason: null, url, startedAt }
}
