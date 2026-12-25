import { getTrackedUpstreamBranch } from '../github/client/lookup/tracked-upstream-branch'
import {
  classifyGlabError,
  getProjectRefForRemote,
  glabExecFileAsync,
  glabHostnameArgs,
  glabRepoExecOptions,
  type LocalGitExecOptions,
  type ProjectRef
} from './gl-utils'
import { encodedProject } from './project-path-encoding'

export type MergeRequestProjectIds = {
  /** Null once the source fork has been deleted. */
  source_project_id?: number | null
  target_project_id?: number | null
}

type BranchLookupContext = {
  repoPath: string
  branchName: string
  projectRef: ProjectRef
  knownHosts: readonly string[]
  connectionId?: string | null
  localGitOptions: LocalGitExecOptions
}

function isForkMergeRequest(row: MergeRequestProjectIds): boolean {
  return (
    typeof row.target_project_id === 'number' &&
    row.source_project_id !== undefined &&
    row.source_project_id !== row.target_project_id
  )
}

async function resolveTrackedForkProjectId(context: BranchLookupContext): Promise<number | null> {
  const { repoPath, branchName, projectRef, knownHosts, connectionId, localGitOptions } = context
  const upstream = await getTrackedUpstreamBranch(
    repoPath,
    branchName,
    connectionId,
    localGitOptions
  )
  if (upstream?.branchName !== branchName) {
    return null
  }
  const upstreamProject = await getProjectRefForRemote(
    repoPath,
    upstream.remoteName,
    knownHosts,
    connectionId,
    localGitOptions
  )
  if (!upstreamProject || upstreamProject.path.toLowerCase() === projectRef.path.toLowerCase()) {
    return null
  }
  try {
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(projectRef, connectionId),
        `projects/${encodedProject(upstreamProject.path)}`
      ],
      glabRepoExecOptions(repoPath, connectionId, localGitOptions)
    )
    const project: { id?: unknown } | null = JSON.parse(stdout)
    return typeof project?.id === 'number' ? project.id : null
  } catch (error) {
    if (classifyGlabError(String(error)).type === 'not_found') {
      return null
    }
    throw error
  }
}

/** GitLab matches `source_branch` by name in every fork; keep only the rows this branch can own. */
export async function excludeUnrelatedForkMergeRequests<Row extends MergeRequestProjectIds>(
  rows: Row[],
  context: BranchLookupContext
): Promise<Row[]> {
  const sameProjectRows = rows.filter((row) => !isForkMergeRequest(row))
  if (sameProjectRows.length === rows.length) {
    return rows
  }
  const forkProjectId = await resolveTrackedForkProjectId(context)
  const trackedForkRows =
    forkProjectId === null ? [] : rows.filter((row) => row.source_project_id === forkProjectId)
  return trackedForkRows.length > 0 ? trackedForkRows : sameProjectRows
}
