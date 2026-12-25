import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { TraceObservationRefusal } from '../../shared/trace-observation'
import { worktreeProjectKey, type ProjectIdentities } from '../plugins/plugin-project-scopes'
import { rawWorkspaceId } from '../plugins/plugin-session-workspaces'
import type { TraceScopeRecord } from './trace-control-store'

/** What the host's own records say about a session. Nothing here comes from its request. */
export type TraceSessionPlace = {
  sessionId: string
  agent: string
  project: string
  workspace: string
  /** Null for a workspace without a Git branch. */
  branch: string | null
}

export type TraceProjectCatalog = Pick<ProjectIdentities, 'projects' | 'folders' | 'worktrees'>

/** The catalog of projects and folders whose files are on this host. */
export type TraceCatalogSource = () => Promise<TraceProjectCatalog>

export function traceBranchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

export function placeTraceSession(
  record: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'location'>,
  catalog: TraceProjectCatalog
): TraceSessionPlace | null {
  const { executionHostId, workspaceId, workspaceKind } = record.location
  if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const workspace = rawWorkspaceId(workspaceId)
  const session = { sessionId: record.sessionId, agent: record.provider, workspace }
  if (workspaceKind === 'folder' && catalog.folders.some((folder) => folder.id === workspace)) {
    return { ...session, project: `folder:${workspace}`, branch: null }
  }
  const worktree = catalog.worktrees.find((tree) => tree.id === workspace)
  const project = worktree && worktreeProjectKey(catalog, worktree)
  return project
    ? { ...session, project, branch: traceBranchName(worktree.branch ?? '') || null }
    : null
}

export function refusePlace(
  place: TraceSessionPlace,
  grant: Pick<TraceScopeRecord, 'workspaces' | 'branches' | 'holdouts'>
): TraceObservationRefusal | null {
  if (grant.holdouts.includes(place.workspace)) {
    return 'held_out'
  }
  if (grant.workspaces && !grant.workspaces.includes(place.workspace)) {
    return 'workspace_out_of_scope'
  }
  if (grant.branches && (place.branch === null || !grant.branches.includes(place.branch))) {
    return 'branch_out_of_scope'
  }
  return null
}

/** The raw IDs of the workspaces a project key covers, or null when it is not on this host. */
export function projectWorkspaces(project: string, catalog: TraceProjectCatalog): string[] | null {
  const folder = catalog.folders.find(({ id }) => `folder:${id}` === project)
  if (folder) {
    return [folder.id]
  }
  return catalog.projects.some(({ id }) => `project:${id}` === project)
    ? catalog.worktrees
        .filter((tree) => worktreeProjectKey(catalog, tree) === project)
        .map(({ id }) => id)
    : null
}
