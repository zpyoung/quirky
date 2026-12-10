import type { GitLabPipelineJob } from '../../shared/gitlab-types'
import { isSameGitLabProjectRef } from '../../shared/gitlab-project-ref'
import { gitLabRunTimes } from './gitlab-run-times'
import { encodedProject } from './project-path-encoding'
import { fetchAllGitLabPages, GitLabIncompletePaginationError } from './gitlab-paginated-list'
import type { LocalGitExecOptions, ProjectRef } from './gl-utils'

// ── Pipeline jobs ──────────────────────────────────────────────────
// Why: GitLab's `/pipelines/:id/jobs` only returns jobs owned by that pipeline.
// Trigger/include bridges live under `/bridges` and their real CI jobs live on
// the child pipeline — Quirky used to show only the parent (often just SAST), so
// Checks looked empty next to gitlab.com's full graph.

/** Cap expanded child-pipeline fan-out so one MR details load stays bounded. */
const MAX_CHILD_PIPELINES_TO_EXPAND = 20
// Why: every fetch spawns a `glab` binary (a remote exec over SSH), and this runs on
// the Checks poll timer. Match gl-utils' MAX_CONCURRENT so a bridge-heavy MR trickles
// its children instead of bursting 20 processes at once.
const MAX_CONCURRENT_CHILD_FETCHES = 4

type GitLabRawJob = {
  id?: number
  name?: string
  stage?: string
  status?: string
  web_url?: string
  duration?: number | null
  started_at?: string | null
  finished_at?: string | null
}

type GitLabRawBridge = {
  id?: number
  name?: string
  stage?: string
  status?: string
  web_url?: string
  duration?: number | null
  started_at?: string | null
  finished_at?: string | null
  downstream_pipeline?: {
    id?: number
    project_id?: number
    status?: string
    web_url?: string
  } | null
}

function mapPipelineJob(
  raw: GitLabRawJob,
  pipelineId: number,
  projectRef: ProjectRef | undefined
): GitLabPipelineJob {
  return {
    id: raw.id ?? 0,
    pipelineId,
    ...(projectRef ? { projectRef } : {}),
    name: raw.name ?? '',
    stage: raw.stage ?? '',
    status: raw.status ?? '',
    webUrl: raw.web_url ?? '',
    duration: typeof raw.duration === 'number' ? raw.duration : null,
    ...gitLabRunTimes(raw)
  }
}

function mapBridgeAsJob(raw: GitLabRawBridge, pipelineId: number): GitLabPipelineJob {
  const childStatus = raw.downstream_pipeline?.status
  return {
    // Why: bridges are not real jobs — omit a positive id so Checks won't try
    // job-trace/retry APIs on them. Rows still render via name + webUrl.
    id: 0,
    pipelineId,
    name: raw.name ?? 'bridge',
    stage: raw.stage ?? '',
    // Prefer the child pipeline's rollup when present — the bridge job itself
    // often stays `success` while the downstream graph is still running/failed.
    status: childStatus || raw.status || '',
    webUrl: raw.downstream_pipeline?.web_url ?? raw.web_url ?? '',
    duration: typeof raw.duration === 'number' ? raw.duration : null,
    // The trigger job's own times can end long before the child pipeline it now stands for.
    ...(childStatus ? {} : gitLabRunTimes(raw))
  }
}

async function fetchPipelineJobList(
  repoPath: string,
  projectRef: ProjectRef,
  pipelineId: number,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  signal: AbortSignal,
  jobProjectRef?: ProjectRef
): Promise<GitLabPipelineJob[]> {
  const jobs = await fetchAllGitLabPages<GitLabRawJob>(
    repoPath,
    projectRef,
    `projects/${encodedProject(projectRef.path)}/pipelines/${pipelineId}/jobs`,
    connectionId,
    localGitOptions,
    signal
  )
  return jobs.map((job) => mapPipelineJob(job, pipelineId, jobProjectRef))
}

async function fetchPipelineBridges(
  repoPath: string,
  projectRef: ProjectRef,
  pipelineId: number,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  signal: AbortSignal
): Promise<GitLabRawBridge[]> {
  return fetchAllGitLabPages<GitLabRawBridge>(
    repoPath,
    projectRef,
    `projects/${encodedProject(projectRef.path)}/pipelines/${pipelineId}/bridges`,
    connectionId,
    localGitOptions,
    signal
  )
}

function childPipelineTarget(
  bridge: GitLabRawBridge,
  parentProjectRef: ProjectRef
): { projectRef: ProjectRef; pipelineId: number } | null {
  const childId = bridge.downstream_pipeline?.id
  if (typeof childId !== 'number') {
    return null
  }
  // Why: prefer path from web_url so same- and cross-project children both work
  // without a project-id lookup. If the URL is missing/unparseable, fall back to
  // the parent project (same-project triggers); wrong-project calls fail soft.
  const webUrl = bridge.downstream_pipeline?.web_url
  if (webUrl) {
    try {
      const url = new URL(webUrl)
      // web_url shape: https://host/group/project/-/pipelines/123
      const marker = url.pathname.indexOf('/-/pipelines/')
      if (marker > 0) {
        const path = url.pathname.slice(1, marker).replace(/\/$/, '')
        if (path) {
          return {
            projectRef: { host: url.host || parentProjectRef.host, path },
            pipelineId: childId
          }
        }
      }
    } catch {
      // fall through to parent project
    }
  }
  return { projectRef: parentProjectRef, pipelineId: childId }
}

/** Results stay in input order; a shared cursor keeps fast workers from idling behind a slow batch. */
async function mapWithConcurrencyLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>
): Promise<R[]> {
  const out = Array.from({ length: items.length }) as R[]
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor
        cursor += 1
        out[index] = await run(items[index])
      }
    })
  )
  return out
}

export async function fetchPipelineJobs(
  repoPath: string,
  projectRef: ProjectRef,
  pipelineId: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabPipelineJob[]> {
  // once the graph has failed, stop sibling page walks nobody will read
  const graphFailed = new AbortController()
  const failGraph = (error: unknown): never => {
    graphFailed.abort()
    throw error
  }
  // bridges and children tolerate a failed first page (e.g. a forbidden child project), never a partial list
  const tolerateUnreadable =
    <T>(fallback: T) =>
    (error: unknown): T =>
      error instanceof GitLabIncompletePaginationError ? failGraph(error) : fallback

  const [parentJobs, bridges] = await Promise.all([
    fetchPipelineJobList(
      repoPath,
      projectRef,
      pipelineId,
      connectionId,
      localGitOptions,
      graphFailed.signal
    ).catch(failGraph),
    fetchPipelineBridges(
      repoPath,
      projectRef,
      pipelineId,
      connectionId,
      localGitOptions,
      graphFailed.signal
    ).catch(tolerateUnreadable<GitLabRawBridge[]>([]))
  ])

  const childTargets: { projectRef: ProjectRef; pipelineId: number }[] = []
  const seenChildIds = new Set<number>()
  for (const bridge of bridges) {
    const target = childPipelineTarget(bridge, projectRef)
    if (!target || seenChildIds.has(target.pipelineId)) {
      continue
    }
    seenChildIds.add(target.pipelineId)
    childTargets.push(target)
    if (childTargets.length >= MAX_CHILD_PIPELINES_TO_EXPAND) {
      break
    }
  }

  const childJobBatches = await mapWithConcurrencyLimit(
    childTargets,
    MAX_CONCURRENT_CHILD_FETCHES,
    (target) =>
      fetchPipelineJobList(
        repoPath,
        target.projectRef,
        target.pipelineId,
        connectionId,
        localGitOptions,
        graphFailed.signal,
        isSameGitLabProjectRef(target.projectRef, projectRef) ? undefined : target.projectRef
      ).catch(tolerateUnreadable<GitLabPipelineJob[]>([]))
  )

  // Parent jobs first, then each child's jobs. A bridge rollup row follows and collapses only
  // into a same-named job of its own child pipeline.
  const expandedNamesByPipeline = new Map(
    childTargets.map((target, index) => [
      target.pipelineId,
      new Set(childJobBatches[index].map((job) => job.name))
    ])
  )
  const seenJobIds = new Set<number>()
  const out: GitLabPipelineJob[] = []
  for (const job of [...parentJobs, ...childJobBatches.flat()]) {
    if (job.id) {
      if (seenJobIds.has(job.id)) {
        continue
      }
      seenJobIds.add(job.id)
    }
    out.push(job)
  }
  for (const bridge of bridges) {
    const childId = bridge.downstream_pipeline?.id
    if (
      bridge.name &&
      childId !== undefined &&
      expandedNamesByPipeline.get(childId)?.has(bridge.name)
    ) {
      continue
    }
    out.push(mapBridgeAsJob(bridge, pipelineId))
  }
  return out
}
