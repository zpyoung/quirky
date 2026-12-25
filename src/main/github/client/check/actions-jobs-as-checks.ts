import { extractExecError } from '../../../git/exec-error'
import { ghExecFileAsync } from '../../gh-utils'
import type { GitHubApiRepository } from '../../github-api-repository'
import { noteRepositoryRateLimitSpend } from '../../rate-limit'
import type { GhExecOptions } from './../github-exec-scope'
import type { RestCheckRun, RestCheckSuite } from './pr-checks-graphql-query'

const MAX_WORKFLOW_RUNS = 30

type WorkflowRun = {
  id?: number
  check_suite_id?: number | null
  status?: string | null
  conclusion?: string | null
}

// Why: fine-grained tokens cannot be granted the Checks permission, but can read Actions.
export function isCheckRunsPermissionDenied(err: unknown): boolean {
  const { stderr, stdout } = extractExecError(err)
  const message = `${stderr}\n${stdout}\n${err instanceof Error ? err.message : ''}`
  return message.toLowerCase().includes('resource not accessible by personal access token')
}

async function readHeadWorkflowRuns(
  ownerRepo: GitHubApiRepository,
  encodedHeadSha: string,
  ghOptions: GhExecOptions,
  cacheArgs: string[]
): Promise<WorkflowRun[]> {
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      ...cacheArgs,
      `repos/${ownerRepo.owner}/${ownerRepo.repo}/actions/runs?head_sha=${encodedHeadSha}&per_page=${MAX_WORKFLOW_RUNS}`
    ],
    ghOptions
  )
  noteRepositoryRateLimitSpend(ownerRepo, 'core', 1)
  const data = JSON.parse(stdout) as { workflow_runs?: WorkflowRun[] }
  return (data.workflow_runs ?? []).filter((run) => typeof run.id === 'number')
}

export type ActionsRunJob = RestCheckRun & {
  run_attempt?: number
  head_sha?: string
  steps?: unknown[]
}

/** One page of the latest jobs in a workflow run. */
export async function readActionsRunJobs(
  ownerRepo: GitHubApiRepository,
  runId: number | string | undefined,
  ghOptions: GhExecOptions,
  cacheArgs: string[],
  page = 1
): Promise<{ jobs: ActionsRunJob[]; total: number }> {
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      ...cacheArgs,
      `repos/${ownerRepo.owner}/${ownerRepo.repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100${page > 1 ? `&page=${page}` : ''}`
    ],
    ghOptions
  )
  noteRepositoryRateLimitSpend(ownerRepo, 'core', 1)
  // SAFETY: GitHub's documented jobs response; callers that decide on a row parse it first.
  const data = JSON.parse(stdout) as { jobs?: ActionsRunJob[]; total_count?: number }
  const jobs = data.jobs ?? []
  return { jobs, total: data.total_count ?? jobs.length }
}

/** The head commit's Actions jobs as check runs; a job's id is its check run's id. */
async function readActionsJobsAsCheckRuns(
  ownerRepo: GitHubApiRepository,
  encodedHeadSha: string,
  ghOptions: GhExecOptions,
  cacheArgs: string[]
): Promise<RestCheckRun[]> {
  const runs = await readHeadWorkflowRuns(ownerRepo, encodedHeadSha, ghOptions, cacheArgs)
  const checkRuns: RestCheckRun[] = []
  for (const run of runs) {
    const { jobs } = await readActionsRunJobs(ownerRepo, run.id, ghOptions, cacheArgs)
    for (const job of jobs) {
      checkRuns.push({ ...job, details_url: job.html_url })
    }
  }
  return checkRuns
}

export async function readRestCheckRuns(
  ownerRepo: GitHubApiRepository,
  encodedHeadSha: string,
  ghOptions: GhExecOptions,
  cacheArgs: string[]
): Promise<RestCheckRun[]> {
  try {
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        ...cacheArgs,
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/commits/${encodedHeadSha}/check-runs?per_page=100`
      ],
      ghOptions
    )
    noteRepositoryRateLimitSpend(ownerRepo, 'core', 1)
    return (JSON.parse(stdout) as { check_runs?: RestCheckRun[] }).check_runs ?? []
  } catch (err) {
    if (!isCheckRunsPermissionDenied(err)) {
      throw err
    }
    return readActionsJobsAsCheckRuns(ownerRepo, encodedHeadSha, ghOptions, cacheArgs)
  }
}

export async function readRestCheckSuites(
  ownerRepo: GitHubApiRepository,
  encodedHeadSha: string,
  ghOptions: GhExecOptions,
  cacheArgs: string[]
): Promise<RestCheckSuite[]> {
  try {
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        ...cacheArgs,
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/commits/${encodedHeadSha}/check-suites?per_page=100`
      ],
      ghOptions
    )
    noteRepositoryRateLimitSpend(ownerRepo, 'core', 1)
    return (JSON.parse(stdout) as { check_suites?: RestCheckSuite[] }).check_suites ?? []
  } catch (err) {
    if (!isCheckRunsPermissionDenied(err)) {
      throw err
    }
    // Each workflow run is its own check suite, so approval blockers still surface.
    const runs = await readHeadWorkflowRuns(ownerRepo, encodedHeadSha, ghOptions, cacheArgs)
    return runs.map((run) => ({
      id: run.check_suite_id ?? undefined,
      status: run.status ?? null,
      conclusion: run.conclusion ?? null,
      app: { name: 'GitHub Actions' }
    }))
  }
}
