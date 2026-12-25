import type { BehaviorReviewUnavailable } from '../../shared/behavior-review/behavior-review'
import {
  approvedCatalog,
  holdsProjectGrant,
  projectWorkspaceIds
} from '../plugins/plugin-project-scopes'
import type { PluginService } from '../plugins/plugin-service'
import { BEHAVIOR_ANALYZER, type AnalyzerPort } from './behavior-reviews'

export type AnalyzerPluginHost = AnalyzerPort & {
  findValidPlugin: (key: string) => { pluginKey: string; projectScopes?: string[] } | null
  options: Pick<PluginService['options'], 'projectCatalog' | 'projectGrants' | 'sourceSnapshots'>
}

/** One workspace, or any workspace of one of a project's repositories. */
export type WorkspaceMember = { workspaceId: string } | { repoId: string }

export type AnalyzedWorkspace = {
  projectKey: string
  workspaceId: string
  repoId: string | null
  kind: 'git' | 'folder'
  path: string
}

/** The workspace on this host that a member names, if the owner lets the analyzer read it. */
export async function analyzedWorkspace(
  member: WorkspaceMember | null,
  plugins: AnalyzerPluginHost
): Promise<AnalyzedWorkspace | BehaviorReviewUnavailable> {
  const { projectCatalog, projectGrants, sourceSnapshots } = plugins.options
  const analyzer = plugins.findValidPlugin(BEHAVIOR_ANALYZER)
  const scopes = analyzer?.projectScopes?.filter((projectKey) =>
    holdsProjectGrant(analyzer, projectKey, projectGrants)
  )
  if (!scopes || !projectCatalog || !sourceSnapshots) {
    return 'not-enabled'
  }
  if (!member) {
    return 'failed'
  }
  // The owner can withdraw the last project while the running plugin still holds it.
  if (scopes.length === 0) {
    return 'not-granted'
  }
  const catalog = approvedCatalog(await projectCatalog(), scopes)
  const repoOf = new Map(catalog.worktrees.map(({ id, repoId }) => [`worktree:${id}`, repoId]))
  const isMember = (workspaceId: string): boolean =>
    'repoId' in member
      ? repoOf.get(workspaceId) === member.repoId
      : [
          member.workspaceId,
          `worktree:${member.workspaceId}`,
          `folder:${member.workspaceId}`
        ].includes(workspaceId)
  const found = scopes.flatMap((projectKey) =>
    projectWorkspaceIds(catalog, projectKey)
      .filter(isMember)
      .map((workspaceId) => ({ projectKey, workspaceId }))
  )
  let reason: BehaviorReviewUnavailable = 'not-granted'
  for (const place of found) {
    const workspace = await sourceSnapshots.resolveWorkspace(place.workspaceId)
    if (workspace && !workspace.remote) {
      const { kind, path } = workspace
      return { ...place, repoId: repoOf.get(place.workspaceId) ?? null, kind, path }
    }
    reason = workspace ? 'remote' : 'failed'
  }
  return reason
}
