import { z } from 'zod'
import type { Repo } from '../../shared/repo-types'
import {
  readActionsRunJobs,
  readRestCheckRuns
} from '../github/client/check/actions-jobs-as-checks'
import { parseActionsRunId } from '../github/client/check/check-detail-field-mapping'
import { assertRateLimitBudget } from '../github/client/lookup/pr-lookup-rate-limit'
import { acquire, release } from '../github/gh-utils'
import {
  resolveGitHubApiRepositoryCandidates,
  resolveGitHubRepoExecution,
  type GitHubApiRepository,
  type GitHubRepoExecOptions
} from '../github/github-api-repository'
import { getLocalProjectGhExecOptions } from '../project-runtime-git-options'
import type { CheckRun, ObservedCheck } from './plugin-check-identity'
import {
  matchRunCheck,
  soleRunId,
  unsupportedCheck,
  type CheckProvider,
  type FoundCheck
} from './plugin-check-providers'

const MAX_JOB_PAGES = 5
const DEFAULT_HOST = 'github.com'

const job = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  run_attempt: z.number().int().min(1),
  head_sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  status: z.string(),
  conclusion: z.string().nullable(),
  steps: z.array(z.unknown()).optional()
})

function outcome({
  status,
  conclusion,
  steps
}: z.infer<typeof job>): Pick<ObservedCheck, 'status' | 'reason'> {
  if (status !== 'completed' || conclusion === 'action_required') {
    return { status: 'pending', reason: null }
  }
  switch (conclusion) {
    case 'success':
      return { status: 'passed', reason: null }
    case 'failure':
      // A job that failed with no step never reached a runner.
      return steps?.length === 0
        ? { status: 'unavailable', reason: 'infrastructure_no_runner' }
        : { status: 'failed', reason: null }
    case 'timed_out':
      return { status: 'failed', reason: 'timed_out' }
    case 'startup_failure':
      return { status: 'unavailable', reason: 'infrastructure_startup_failure' }
    case 'cancelled':
      return { status: 'canceled', reason: null }
    case 'skipped':
    case 'neutral':
      return { status: 'skipped', reason: conclusion }
    case null:
    default:
      return { status: 'unavailable', reason: 'conclusion_unknown' }
  }
}

const repositoryName = ({ host, owner, repo }: GitHubApiRepository) =>
  `${host ?? DEFAULT_HOST}/${owner}/${repo}`

function parseRepository(name: string): GitHubApiRepository {
  const [host, owner, repo] = name.split('/')
  if (!host || !owner || !repo) {
    throw new Error('repository_unknown')
  }
  return { owner, repo, ...(host === DEFAULT_HOST ? {} : { host }) }
}

const execOptions = (repo: Repo) => ({
  ...getLocalProjectGhExecOptions(repo),
  admissionTier: 'background' as const
})

/** One admitted, budgeted GitHub operation against one repository. */
async function withRepository<T>(
  repo: Repo,
  repository: GitHubApiRepository,
  read: (ownerRepo: GitHubApiRepository, ghOptions: GitHubRepoExecOptions) => Promise<T>
): Promise<T> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repo.path,
    repository,
    null,
    execOptions(repo)
  )
  if (!ownerRepo) {
    throw new Error('repository_unknown')
  }
  await assertRateLimitBudget('core', ownerRepo)
  await acquire()
  try {
    return await read(ownerRepo, ghOptions)
  } finally {
    release()
  }
}

async function readRun(repo: Repo, run: CheckRun): Promise<ObservedCheck[]> {
  return withRepository(repo, parseRepository(run.repository), async (ownerRepo, ghOptions) => {
    const jobs: unknown[] = []
    for (let page = 1; page <= MAX_JOB_PAGES; page += 1) {
      const read = await readActionsRunJobs(ownerRepo, run.runId, ghOptions, [], page)
      jobs.push(...read.jobs)
      if (!read.jobs.length || jobs.length >= read.total) {
        break
      }
    }
    return jobs.flatMap((raw) => {
      const row = job.safeParse(raw)
      return row.success
        ? [
            {
              id: String(row.data.id),
              name: row.data.name,
              attempt: row.data.run_attempt,
              revision: row.data.head_sha,
              ...outcome(row.data)
            }
          ]
        : []
    })
  })
}

export const gitHubChecks: CheckProvider = {
  readRun,
  async findCheck(repo, query) {
    const { candidates } = await resolveGitHubApiRepositoryCandidates(
      repo.path,
      null,
      execOptions(repo)
    )
    let answer: FoundCheck = unsupportedCheck('check_not_found')
    let failed = 0
    for (const repository of candidates) {
      try {
        const named = query.runId
          ? []
          : (
              await withRepository(repo, repository, (ownerRepo, ghOptions) =>
                readRestCheckRuns(ownerRepo, query.revision, ghOptions, [])
              )
            ).filter((seen) => seen.name === query.check)
        const sole = soleRunId(
          named.map((seen) => parseActionsRunId(seen.details_url)),
          query.runId
        )
        if ('reason' in sole) {
          answer = sole.reason === 'check_not_found' ? answer : unsupportedCheck(sole.reason)
          continue
        }
        const run: CheckRun = {
          repoId: repo.id,
          provider: 'github-actions',
          repository: repositoryName(repository),
          runId: sole.runId
        }
        const found = matchRunCheck(run, await readRun(repo, run), query)
        if (found.state === 'found') {
          return found
        }
        answer = found
      } catch {
        // A fork's commit may be unknown upstream, so the other remote still has to be asked.
        failed += 1
      }
    }
    return answer.state === 'unsupported' && failed && answer.reason === 'check_not_found'
      ? unsupportedCheck('provider_unavailable')
      : answer
  }
}
