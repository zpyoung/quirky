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
import type { PolicyCheck } from './check-policy'
import type { CheckPlanRecords, StoredCheck } from './check-plan-records'
import { checkExpectation, lastAttempt, type CheckBindings } from './check-verdicts'
import { policyInForce } from './check-policy'
import { readPolicyText } from './policy-in-force'
import { commitCheckInput, workspaceCommit } from './workspace-check-input'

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

/** What a CI read needs of the chat's situation, without the service that owns it. */
export type CiSituation = {
  directory: string
  checks: PolicyCheck[]
  bindings: CheckBindings
  requirementsSince: number | null
}

export type CiReadDeps = {
  records: CheckPlanRecords
  directory: (sessionId: string) => Promise<string | null>
  situation: (sessionId: string) => Promise<CiSituation | null>
  readCi: ReadCiChecks
  time: () => string
}

/** Reads CI again for the commit the workspace is on, unless every check passed there or it is
 *  `justRead`. */
export async function readOpenCiChecks(
  deps: CiReadDeps,
  sessionId: string,
  review: ChatReviewLink,
  justRead: string | null
): Promise<{ read: boolean; waiting: boolean }> {
  const directory = await deps.directory(sessionId)
  const stored = deps.records.plan(sessionId)
  if (directory === null || !stored) {
    return { read: false, waiting: false }
  }
  const { policy } = policyInForce(stored.baseline.policyText, await readPolicyText(directory))
  const checks = (policy?.checks ?? []).filter(({ ci }) => ci)
  const commit = checks.length > 0 ? await workspaceCommit(directory) : null
  const statuses = () => {
    const records = deps.records.results(sessionId)
    return checks.map(
      (check) => records.find(({ id }) => id === `ci:${commit}:${check.id}`)?.result.status
    )
  }
  const read =
    commit !== null && commit !== justRead && statuses().some((status) => status !== 'passed')
  if (read) {
    await readCiChecks(deps, sessionId, review, commit)
  }
  return { read, waiting: commit !== null && statuses().includes('pending') }
}

/** Reads CI for `head`; `null` means the commit the workspace is on. The records this read
 *  wrote, so a caller can tell fresh evidence from a cached result. */
export async function readCiChecks(
  deps: CiReadDeps,
  sessionId: string,
  review: ChatReviewLink,
  head: string | null
): Promise<StoredCheck[]> {
  const situation = await deps.situation(sessionId)
  const checks = situation?.checks ?? []
  if (!situation || checks.length === 0) {
    return []
  }
  const { directory, bindings } = situation
  const commit = head ?? (await workspaceCommit(directory))
  const input = commit && (await commitCheckInput(directory, commit))
  const reported = input && (await deps.readCi(directory, review, commit))
  if (!input || !reported || reported.length === 0) {
    return []
  }
  const written: StoredCheck[] = []
  for (const check of checks) {
    const { status, reason, url, startedAt, runId, checkRunId } = ciOutcome(
      check.ci ?? [],
      reported
    )
    const recordId = `ci:${commit}:${check.id}`
    const known = deps.records.results(sessionId)
    const own = known.find(({ id }) => id === recordId)
    // A run from before this scope was approved can't speak for it.
    const inScope =
      situation.requirementsSince === null ||
      (startedAt !== null && startedAt >= situation.requirementsSince)
    const expected = checkExpectation(
      { check, files: [] },
      {
        ...bindings,
        input,
        requirementRevision: inScope ? bindings.requirementRevision : null
      }
    )
    const evidence = `ci:${commit.slice(0, 12)}:${check.id}`
    const record = {
      result: {
        ...expected,
        attempt: own?.result.attempt ?? lastAttempt(expected, known) + 1,
        status,
        reason,
        observedAt: deps.time(),
        evidence: [{ id: evidence, digest: null }]
      },
      files: [],
      urls: url ? { [evidence]: url } : {},
      ...(runId !== null || checkRunId !== null ? { ciRun: { runId, checkRunId } } : {})
    }
    deps.records.saveResult(sessionId, recordId, record)
    written.push({ id: recordId, ...record })
  }
  return written
}
