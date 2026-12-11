import type { BrowserWindow } from 'electron'
import { ipcMain } from 'electron'
import type { Store } from '../../persistence'
import type { FolderWorkspace } from '../../../shared/folder-workspace-types'
import type { FolderWorkspacePathStatusRequest } from '../../../shared/folder-workspace-path-status'
import {
  assertFolderWorkspacePathUsable,
  getFolderWorkspacePathStatus,
  getFolderWorkspacePathStatusForPath,
  inferFolderWorkspacePathConnection
} from '../../project-groups/folder-workspace-path-status'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { notifyReposChanged } from './repos-changed-notification'
import { folderWorkspaceKey } from '../../../shared/workspace-scope'
import { ensureFolderWorkspacePortBlock } from '../../ports/workspace-port-block-assignment'
import { startProjectGroupFolderSetup } from '../../project-groups/project-group-folder-hooks'
import {
  FolderWorkspaceCreateArgs,
  FolderWorkspacePathStatusArgs,
  FolderWorkspaceSelectorArgs,
  FolderWorkspaceUpdateArgs,
  parseProjectGroupIpcArgs
} from './repo-ipc-arg-schemas'
import { visibleFolderWorkspaces } from '../../ssh/quirkyd-retained-source'
import {
  isLocalWslMoveRow,
  shouldDropWslMoveProjectUpdate
} from '../../persistence/moving-wsl-projects/wsl-move-scope-guard'
import { assertWorkspaceNotHeldForRemoval } from '../../workspace-cleanup-holds'

export function registerFolderWorkspaceHandlers(
  mainWindow: BrowserWindow,
  store: Store,
  runtime: Pick<QuirkyRuntimeService, 'deleteFolderWorkspace'> &
    Partial<
      Pick<
        QuirkyRuntimeService,
        | 'sleepManagedWorktree'
        | 'notifyReposChangedForRemoteClients'
        | 'provisionManagedWorktreeTerminals'
      >
    >
): void {
  ipcMain.handle('folderWorkspaces:list', (): FolderWorkspace[] => visibleFolderWorkspaces(store))

  ipcMain.handle('folderWorkspaces:getPathStatus', async (_event, rawArgs: unknown) => {
    const args = parseProjectGroupIpcArgs(
      FolderWorkspacePathStatusArgs,
      rawArgs,
      'invalid_folder_workspace_path_status_args'
    ) as FolderWorkspacePathStatusRequest
    return getFolderWorkspacePathStatus(store, args)
  })

  ipcMain.handle(
    'folderWorkspaces:create',
    async (_event, rawArgs: unknown): Promise<FolderWorkspace> => {
      const args = parseProjectGroupIpcArgs(
        FolderWorkspaceCreateArgs,
        rawArgs,
        'invalid_folder_workspace_create_args'
      )
      const projectGroups = store.getProjectGroups()
      const group = projectGroups.find((entry) => entry.id === args.projectGroupId)
      const folderPath =
        typeof args.folderPath === 'string' && args.folderPath.trim().length > 0
          ? args.folderPath
          : group?.parentPath
      if (!group || !folderPath) {
        throw new Error('folder_workspace_project_group_not_found')
      }
      const status = await getFolderWorkspacePathStatusForPath({
        folderPath,
        projectGroupId: group.id,
        connectionId: args.connectionId ?? group.connectionId ?? null,
        projectGroups,
        repos: store.getRepos()
      })
      assertFolderWorkspacePathUsable(status)
      const created = store.createFolderWorkspace({
        ...args,
        creatorProvenance: { kind: 'host' }
      })
      ensureFolderWorkspacePortBlock(store, created.id)
      const workspace = store.getFolderWorkspace(created.id) ?? created
      notifyReposChanged(mainWindow)
      const provision = runtime.provisionManagedWorktreeTerminals?.bind(runtime)
      if (group.folderScripts?.setup.trim() && provision) {
        const connection = inferFolderWorkspacePathConnection({
          folderPath,
          projectGroupId: group.id,
          connectionId: workspace.connectionId ?? null,
          projectGroups,
          repos: store.getRepos()
        })
        if (connection.kind === 'local') {
          await startProjectGroupFolderSetup(group, workspace, null, provision)
        }
      }
      return workspace
    }
  )

  ipcMain.handle(
    'folderWorkspaces:update',
    async (_event, rawArgs: unknown): Promise<FolderWorkspace | null> => {
      const args = parseProjectGroupIpcArgs(
        FolderWorkspaceUpdateArgs,
        rawArgs,
        'invalid_folder_workspace_update_args'
      )
      const existing = store.getFolderWorkspace(args.folderWorkspaceId)
      const ref = { folderWorkspaceId: args.folderWorkspaceId }
      if (
        existing &&
        isLocalWslMoveRow(existing) &&
        shouldDropWslMoveProjectUpdate(store, ref, args.updates)
      ) {
        return existing
      }
      if (
        typeof args.updates.folderPath === 'string' &&
        args.updates.folderPath.trim().length > 0
      ) {
        const workspace = store.getFolderWorkspace(args.folderWorkspaceId)
        if (!workspace) {
          return null
        }
        const projectGroups = store.getProjectGroups()
        const status = await getFolderWorkspacePathStatusForPath({
          folderPath: args.updates.folderPath,
          projectGroupId: workspace.projectGroupId,
          connectionId:
            workspace.connectionId ??
            projectGroups.find((entry) => entry.id === workspace.projectGroupId)?.connectionId ??
            null,
          projectGroups,
          repos: store.getRepos()
        })
        assertFolderWorkspacePathUsable(status)
      }
      const { addTags, removeTags, ...storeUpdates } = args.updates
      const updates: typeof storeUpdates & Pick<Partial<FolderWorkspace>, 'tags'> =
        addTags?.length || removeTags?.length
          ? {
              ...storeUpdates,
              tags: store.assignWorktreeTags(existing?.tags, { add: addTags, remove: removeTags })
            }
          : storeUpdates
      // the store mutates the row `existing` points at, so read the prior flag first
      const wasArchived = existing?.isArchived === true
      const updated = store.updateFolderWorkspace(args.folderWorkspaceId, updates)
      if (updated) {
        notifyReposChanged(mainWindow)
        if (
          updates.isArchived !== undefined ||
          updates.tags !== undefined ||
          updates.diffComments !== undefined ||
          updates.diffCommentChanges !== undefined
        ) {
          runtime.notifyReposChangedForRemoteClients?.()
        }
        if (updates.isArchived === true && !wasArchived) {
          // Best effort: the flag is saved, and the renderer's own archive flow also sleeps.
          void Promise.resolve()
            .then(() =>
              runtime.sleepManagedWorktree?.(`id:${folderWorkspaceKey(args.folderWorkspaceId)}`)
            )
            .catch(() => undefined)
        }
      }
      return updated
    }
  )

  ipcMain.handle('folderWorkspaces:delete', async (_event, rawArgs: unknown) => {
    const args = parseProjectGroupIpcArgs(
      FolderWorkspaceSelectorArgs,
      rawArgs,
      'invalid_folder_workspace_delete_args'
    )
    assertWorkspaceNotHeldForRemoval(folderWorkspaceKey(args.folderWorkspaceId))
    // Why: the runtime owns PTY/browser/session teardown and notifies on success.
    const result = await runtime.deleteFolderWorkspace(args.folderWorkspaceId, args)
    return args.includeArchiveResult ? result : result.deleted
  })
}
