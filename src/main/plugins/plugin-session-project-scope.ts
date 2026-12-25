import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  approvedCatalog,
  holdsProjectGrant,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'
import type { ProjectWorkspaces } from './plugin-session-workspaces'

export function hasSessionGrant(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  grants: ProjectGrantsSource | undefined
): boolean {
  return (
    plugin.manifest.requires?.sessions === 1 &&
    plugin.manifest.requires?.projects === 1 &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'sessions:manage') &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'projects:read') &&
    holdsProjectGrant(plugin, projectKey, grants)
  )
}

/** Ask before and after a read: the owner can withdraw the project while it runs. */
export function requireSessionGrant(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  check: () => void,
  grants: ProjectGrantsSource | undefined
): void {
  check()
  if (!hasSessionGrant(plugin, projectKey, grants)) {
    throw new Error('scope_denied')
  }
}

/** The workspaces of one granted project, never of the plugin's other grants. */
export async function projectWorkspaces(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void,
  grants: ProjectGrantsSource | undefined
): Promise<ProjectWorkspaces> {
  if (!hasSessionGrant(plugin, projectKey, grants) || !catalog) {
    throw new Error('scope_denied')
  }
  const approved = approvedCatalog(await catalog(), [projectKey])
  requireSessionGrant(plugin, projectKey, check, grants)
  return {
    worktreeIds: approved.worktrees.map((worktree) => worktree.id),
    folderIds: approved.folders.map((folder) => folder.id)
  }
}

export async function directoryWorkspaces(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void,
  grants: ProjectGrantsSource | undefined
): Promise<ProjectWorkspaces> {
  if (plugin.manifest.requires?.['sessions.directory'] !== 1) {
    throw new Error('unsupported_contract')
  }
  return projectWorkspaces(plugin, projectKey, catalog, check, grants)
}
