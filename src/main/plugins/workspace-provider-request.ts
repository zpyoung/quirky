import { parseWorkspaceKey } from '../../shared/workspace-scope'
import type { HostConsumer, HostRequest } from './plugin-host-requests'
import { worktreeProjectKey, type ProjectIdentities } from './plugin-project-scopes'
import type { PluginService } from './plugin-service'

type RequestHost = Pick<PluginService, 'whenReady'> & {
  options: Pick<
    PluginService['options'],
    'isPluginSystemEnabled' | 'projectCatalog' | 'projectGrants'
  >
  workflows: Pick<PluginService['workflows'], 'requestForHost'>
}
let owner: RequestHost | null = null

export function installHostRequestOwner(service: RequestHost | null): void {
  owner = service
}

/** The project and member an approved provider knows a workspace by. */
export function workspaceProviderScope(
  catalog: Pick<ProjectIdentities, 'projects' | 'folders' | 'worktrees'>,
  workspace: { worktreeId: string | null; repoId: string }
): { projectKey: string; memberKey: string } | null {
  const key = workspace.worktreeId ? parseWorkspaceKey(workspace.worktreeId) : null
  if (key?.type === 'folder') {
    const id = key.folderWorkspaceId
    return catalog.folders.some((folder) => folder.id === id)
      ? { projectKey: `folder:${id}`, memberKey: id }
      : null
  }
  const tree = catalog.worktrees.find(({ id }) => id === workspace.worktreeId)
  const projectKey = worktreeProjectKey(catalog, {
    repoId: workspace.repoId,
    projectId: tree?.projectId ?? null
  })
  return projectKey ? { projectKey, memberKey: workspace.repoId } : null
}

export async function requestForWorkspace(
  consumer: HostConsumer,
  target: Pick<HostRequest, 'pluginKey' | 'name' | 'version'>,
  workspace: { worktreeId: string | null; repoId: string },
  input: (memberKey: string) => unknown
): Promise<{ result: unknown } | null> {
  const host = owner
  if (!host?.options.isPluginSystemEnabled()) {
    return null
  }
  await host.whenReady('invocation')
  const catalog = await host.options.projectCatalog?.()
  const scope = catalog && workspaceProviderScope(catalog, workspace)
  return scope
    ? host.workflows.requestForHost({
        ...target,
        consumer,
        projectKey: scope.projectKey,
        projectGrants: host.options.projectGrants,
        input: input(scope.memberKey)
      })
    : null
}
