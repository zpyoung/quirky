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
  noteRepositoryRateLimitSpend(ownerRepo, 'core', 1, ghOptions)
  const data = JSON.parse(stdout) as { workflow_runs?: WorkflowRun[] }
  return (data.workflow_runs ?? []).filter((run) => typeof run.id === 'number')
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
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        ...cacheArgs,
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`
      ],
      ghOptions
    )
    noteRepositoryRateLimitSpend(ownerRepo, 'core', 1, ghOptions)
    const data = JSON.parse(stdout) as { jobs?: RestCheckRun[] }
    for (const job of data.jobs ?? []) {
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
    noteRepositoryRateLimitSpend(ownerRepo, 'core', 1, ghOptions)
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
    noteRepositoryRateLimitSpend(ownerRepo, 'core', 1, ghOptions)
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
