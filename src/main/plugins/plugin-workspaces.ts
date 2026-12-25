import {
  workspaceDiscardParams,
  workspaceDiscardPreviewParams,
  workspaceDiscardPreviewResult,
  workspaceDiscardResult,
  type WorkspaceDiscardParams,
  type WorkspaceDiscardPreviewParams,
  type WorkspaceDiscardPreviewResult,
  type WorkspaceDiscardResult
} from '../../shared/plugins/workspace-discard'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import type {
  WorkspaceCopyFileParams,
  WorkspaceCopyFileResult,
  WorkspaceCreateFolderParams,
  WorkspaceCreateFolderResult,
  WorkspaceCreateWorktreeParams,
  WorkspaceCreateWorktreeResult,
  WorkspaceDeleteFolderParams,
  WorkspaceDeleteFolderResult,
  WorkspaceInspectParams,
  WorkspaceInspectResult,
  WorkspaceReadFileParams,
  WorkspaceReadFileResult,
  WorkspaceRemoveWorktreeParams,
  WorkspaceRemoveWorktreeResult,
  WorkspaceWriteFileParams,
  WorkspaceWriteFileResult
} from '../../shared/plugins/workspace-operations'
import {
  workspaceCopyFileParams,
  workspaceCopyFileResult,
  workspaceCreateFolderParams,
  workspaceCreateFolderResult,
  workspaceCreateWorktreeParams,
  workspaceCreateWorktreeResult,
  workspaceDeleteFolderParams,
  workspaceDeleteFolderResult,
  workspaceInspectParams,
  workspaceInspectResult,
  workspaceReadFileParams,
  workspaceReadFileResult,
  workspaceRemoveWorktreeParams,
  workspaceRemoveWorktreeResult,
  workspaceWriteFileParams,
  workspaceWriteFileResult
} from '../../shared/plugins/workspace-operations'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'
import { rawWorkspaceId } from './plugin-session-workspaces'

export type WorkspacesPort = {
  createWorktree(
    pluginKey: string,
    params: WorkspaceCreateWorktreeParams
  ): Promise<WorkspaceCreateWorktreeResult>
  removeWorktree(
    pluginKey: string,
    params: WorkspaceRemoveWorktreeParams
  ): Promise<WorkspaceRemoveWorktreeResult>
  /** `createWorktree` without links, copied files, setup script or first terminals. */
  createBareWorktree(
    pluginKey: string,
    params: WorkspaceCreateWorktreeParams
  ): Promise<WorkspaceCreateWorktreeResult>
  discardPreview(
    pluginKey: string,
    params: WorkspaceDiscardPreviewParams
  ): Promise<WorkspaceDiscardPreviewResult>
  discardWorktree(
    pluginKey: string,
    params: WorkspaceDiscardParams
  ): Promise<WorkspaceDiscardResult>
  createFolder(
    pluginKey: string,
    params: WorkspaceCreateFolderParams
  ): Promise<WorkspaceCreateFolderResult>
  deleteFolder(
    pluginKey: string,
    params: WorkspaceDeleteFolderParams
  ): Promise<WorkspaceDeleteFolderResult>
  inspect(pluginKey: string, params: WorkspaceInspectParams): Promise<WorkspaceInspectResult>
  readFile(pluginKey: string, params: WorkspaceReadFileParams): Promise<WorkspaceReadFileResult>
  writeFile(pluginKey: string, params: WorkspaceWriteFileParams): Promise<WorkspaceWriteFileResult>
  copyFile(pluginKey: string, params: WorkspaceCopyFileParams): Promise<WorkspaceCopyFileResult>
}

export type WorkspaceOperationMethod =
  | 'workspaces.createWorktree'
  | 'workspaces.removeWorktree'
  | 'workspaces.createBareWorktree'
  | 'workspaces.discardPreview'
  | 'workspaces.discardWorktree'
  | 'workspaces.createFolder'
  | 'workspaces.deleteFolder'
  | 'workspaces.inspect'
  | 'workspaces.readFile'
  | 'workspaces.writeFile'
  | 'workspaces.copyFile'

function hasWorkspaceGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  return (
    plugin.manifest.requires?.workspaces === 1 &&
    plugin.manifest.requires?.projects === 1 &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'workspaces:manage') &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'projects:read') &&
    Boolean(plugin.projectScopes?.includes(projectKey))
  )
}

async function verifyWorkspaceAccess(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  workspaceId: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void
): Promise<void> {
  if (!hasWorkspaceGrant(plugin, projectKey) || !catalog) {
    throw new Error('scope_denied')
  }
  const approved = approvedCatalog(await catalog(), plugin.projectScopes ?? [])
  check()
  const knownWorktree = approved.worktrees.some((wt) => wt.id === workspaceId)
  const knownFolder = approved.folders.some((f) => f.id === workspaceId)
  if (!knownWorktree && !knownFolder && !workspaceId.startsWith(`${plugin.pluginKey}:`)) {
    throw new Error('scope_denied')
  }
}

async function verifyRepoAccess(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  repoId: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void
): Promise<void> {
  if (!hasWorkspaceGrant(plugin, projectKey) || !catalog) {
    throw new Error('scope_denied')
  }
  const approved = approvedCatalog(await catalog(), plugin.projectScopes ?? [])
  check()
  const knownRepo = approved.repos.some((repo) => repo.id === repoId)
  if (!knownRepo) {
    throw new Error('scope_denied')
  }
}

/** Checks the repository, because a repeated discard names a worktree the catalog no longer lists. */
function verifyWorktreeRepoAccess(
  plugin: ValidDiscoveredPlugin,
  { projectKey, workspaceId }: WorkspaceDiscardPreviewParams,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void
): Promise<void> {
  const repoId = getRepoIdFromWorktreeId(rawWorkspaceId(workspaceId))
  return verifyRepoAccess(plugin, projectKey, repoId, catalog, check)
}

function requireDiscardContract(plugin: ValidDiscoveredPlugin): void {
  if (plugin.manifest.requires?.['workspaces.discard'] !== 1) {
    throw new Error('unsupported_contract')
  }
}

/** Dispatches a project-scoped workspaces@1 operation with pre/post grant validation. */
export async function dispatchScopedWorkspaceOperation(
  plugin: ValidDiscoveredPlugin,
  method: WorkspaceOperationMethod,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: WorkspacesPort | undefined,
  check: () => void
): Promise<unknown> {
  if (!port) {
    throw new Error('unsupported_contract')
  }
  switch (method) {
    case 'workspaces.createWorktree': {
      const params = workspaceCreateWorktreeParams.parse(input)
      await verifyRepoAccess(plugin, params.projectKey, params.repoId, catalog, check)
      const res = await port.createWorktree(plugin.pluginKey, params)
      check()
      return workspaceCreateWorktreeResult.parse(res)
    }
    case 'workspaces.removeWorktree': {
      const params = workspaceRemoveWorktreeParams.parse(input)
      await verifyWorkspaceAccess(plugin, params.projectKey, params.workspaceId, catalog, check)
      const res = await port.removeWorktree(plugin.pluginKey, params)
      check()
      return workspaceRemoveWorktreeResult.parse(res)
    }
    case 'workspaces.createBareWorktree': {
      requireDiscardContract(plugin)
      const params = workspaceCreateWorktreeParams.parse(input)
      await verifyRepoAccess(plugin, params.projectKey, params.repoId, catalog, check)
      const res = await port.createBareWorktree(plugin.pluginKey, params)
      check()
      return workspaceCreateWorktreeResult.parse(res)
    }
    case 'workspaces.discardPreview': {
      requireDiscardContract(plugin)
      const params = workspaceDiscardPreviewParams.parse(input)
      await verifyWorktreeRepoAccess(plugin, params, catalog, check)
      const res = await port.discardPreview(plugin.pluginKey, params)
      check()
      return workspaceDiscardPreviewResult.parse(res)
    }
    case 'workspaces.discardWorktree': {
      requireDiscardContract(plugin)
      const params = workspaceDiscardParams.parse(input)
      await verifyWorktreeRepoAccess(plugin, params, catalog, check)
      const res = await port.discardWorktree(plugin.pluginKey, params)
      check()
      return workspaceDiscardResult.parse(res)
    }
    case 'workspaces.createFolder': {
      const params = workspaceCreateFolderParams.parse(input)
      if (!hasWorkspaceGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.createFolder(plugin.pluginKey, params)
      check()
      return workspaceCreateFolderResult.parse(res)
    }
    case 'workspaces.deleteFolder': {
      const params = workspaceDeleteFolderParams.parse(input)
      await verifyWorkspaceAccess(plugin, params.projectKey, params.workspaceId, catalog, check)
      const res = await port.deleteFolder(plugin.pluginKey, params)
      check()
      return workspaceDeleteFolderResult.parse(res)
    }
    case 'workspaces.inspect': {
      const params = workspaceInspectParams.parse(input)
      await verifyWorkspaceAccess(plugin, params.projectKey, params.workspaceId, catalog, check)
      const res = await port.inspect(plugin.pluginKey, params)
      check()
      return workspaceInspectResult.parse(res)
    }
    case 'workspaces.readFile': {
      const params = workspaceReadFileParams.parse(input)
      await verifyWorkspaceAccess(plugin, params.projectKey, params.workspaceId, catalog, check)
      const res = await port.readFile(plugin.pluginKey, params)
      check()
      return workspaceReadFileResult.parse(res)
    }
    case 'workspaces.writeFile': {
      const params = workspaceWriteFileParams.parse(input)
      await verifyWorkspaceAccess(plugin, params.projectKey, params.workspaceId, catalog, check)
      const res = await port.writeFile(plugin.pluginKey, params)
      check()
      return workspaceWriteFileResult.parse(res)
    }
    case 'workspaces.copyFile': {
      const params = workspaceCopyFileParams.parse(input)
      await verifyWorkspaceAccess(plugin, params.projectKey, params.fromWorkspaceId, catalog, check)
      await verifyWorkspaceAccess(plugin, params.projectKey, params.toWorkspaceId, catalog, check)
      const res = await port.copyFile(plugin.pluginKey, params)
      check()
      return workspaceCopyFileResult.parse(res)
    }
  }
}
