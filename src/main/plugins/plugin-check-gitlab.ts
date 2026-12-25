import { z } from 'zod'
import type { Repo } from '../../shared/repo-types'
import { getProjectSlug } from '../gitlab/client'
import { fetchAllGitLabPages } from '../gitlab/gitlab-paginated-list'
import { acquire, release, type ProjectRef } from '../gitlab/gl-utils'
import { encodedProject } from '../gitlab/project-path-encoding'
import type { CheckRun, ObservedCheck } from './plugin-check-identity'
import {
  matchRunCheck,
  soleRunId,
  unsupportedCheck,
  type CheckProvider
} from './plugin-check-providers'

const EXEC_OPTIONS = { admissionTier: 'background' as const }

const RUNNER_FAILURES = new Set([
  'runner_system_failure',
  'stuck_or_timeout_failure',
  'scheduler_failure',
  'data_integrity_failure',
  'api_failure',
  'runner_unsupported',
  'no_matching_runner',
  'ci_quota_exceeded'
])

const commitStatus = z.object({
  name: z.string(),
  pipeline_id: z.number().int().positive().nullish()
})
const job = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  status: z.string(),
  failure_reason: z.string().nullish(),
  pipeline: z.object({ sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/) })
})

function outcome({
  status,
  failure_reason
}: z.infer<typeof job>): Pick<ObservedCheck, 'status' | 'reason'> {
  switch (status) {
    case 'success':
      return { status: 'passed', reason: null }
    case 'failed':
      return failure_reason && RUNNER_FAILURES.has(failure_reason)
        ? { status: 'unavailable', reason: `infrastructure_${failure_reason}` }
        : { status: 'failed', reason: null }
    case 'canceled':
      return { status: 'canceled', reason: null }
    case 'skipped':
      return { status: 'skipped', reason: null }
    default:
      return { status: 'pending', reason: null }
  }
}

/** One admitted read of a complete GitLab list. */
async function readList(repo: Repo, project: ProjectRef, path: string): Promise<unknown[]> {
  await acquire()
  try {
    return await fetchAllGitLabPages<unknown>(
      repo.path,
      project,
      `projects/${encodedProject(project.path)}/${path}`,
      null,
      EXEC_OPTIONS
    )
  } finally {
    release()
  }
}

async function readRun(repo: Repo, run: CheckRun): Promise<ObservedCheck[]> {
  const separator = run.repository.indexOf('/')
  const project = {
    host: run.repository.slice(0, separator),
    path: run.repository.slice(separator + 1)
  }
  const rows = await readList(repo, project, `pipelines/${run.runId}/jobs?include_retried=true`)
  const jobs = rows
    .flatMap((raw) => {
      const row = job.safeParse(raw)
      return row.success ? [row.data] : []
    })
    .sort((left, right) => left.id - right.id)
  const attempts = new Map<string, number>()
  return jobs.map((row) => {
    // GitLab gives a retried job a new ID and no attempt number.
    const attempt = (attempts.get(row.name) ?? 0) + 1
    attempts.set(row.name, attempt)
    return {
      id: String(row.id),
      name: row.name,
      attempt,
      revision: row.pipeline.sha,
      ...outcome(row)
    }
  })
}

export const gitLabChecks: CheckProvider = {
  readRun,
  async findCheck(repo, query) {
    const project = await getProjectSlug(repo.path, null, { localGitExecOptions: EXEC_OPTIONS })
    if (!project) {
      return unsupportedCheck('provider_unavailable')
    }
    const statuses = query.runId
      ? []
      : await readList(repo, project, `repository/commits/${query.revision}/statuses`)
    const sole = soleRunId(
      statuses.flatMap((raw) => {
        const row = commitStatus.safeParse(raw)
        return row.success && row.data.name === query.check
          ? [row.data.pipeline_id ?? undefined]
          : []
      }),
      query.runId
    )
    if ('reason' in sole) {
      return unsupportedCheck(sole.reason)
    }
    const run: CheckRun = {
      repoId: repo.id,
      provider: 'gitlab-ci',
      repository: `${project.host}/${project.path}`,
      runId: sole.runId
    }
    return matchRunCheck(run, await readRun(repo, run), query)
  }
}
