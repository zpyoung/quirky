import { defineMethod, InvalidArgumentError } from '../core'
import type { WorktreeArchiveWarningCode } from '../../../../shared/runtime-worktree-contracts'
import { resolveRpcWorkspaceCreatorProvenance } from '../workspace-creator-context'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import { assertWorkspaceNotHeldForRemoval } from '../../../workspace-cleanup-holds'
import {
  FolderWorkspaceCreate,
  FolderWorkspaceDelete,
  FolderWorkspacePathStatus,
  FolderWorkspaceUpdate
} from '../../../../shared/rpc-contract/folder-workspace-params'

export const FOLDER_WORKSPACE_METHODS = [
  defineMethod({
    name: 'folderWorkspace.list',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => ({
      folderWorkspaces: runtime.listVisibleFolderWorkspaces()
    })
  }),
  defineMethod({
    name: 'folderWorkspace.create',
    permission: 'workspace',
    params: FolderWorkspaceCreate,
    handler: async (params, context) => ({
      folderWorkspace: await context.runtime.createFolderWorkspace({
        ...params,
        creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context)
      })
    })
  }),
  defineMethod({
    name: 'folderWorkspace.update',
    permission: 'workspace',
    params: FolderWorkspaceUpdate,
    handler: async (params, { runtime }) => {
      const warnings: WorktreeArchiveWarningCode[] = []
      const folderWorkspace = await runtime.updateFolderWorkspace(params.folderWorkspaceId, {
        ...params.updates,
        onWarning: (code) => warnings.push(code)
      })
      return {
        folderWorkspace,
        ...(folderWorkspace && params.updates.diffCommentChanges
          ? { diffCommentChangesApplied: true }
          : {}),
        ...(folderWorkspace && params.updates.diffCommentChanges?.removeDelivered
          ? { diffCommentDeliveryApplied: true }
          : {}),
        ...(warnings.length > 0 ? { warnings } : {})
      }
    }
  }),
  defineMethod({
    name: 'folderWorkspace.delete',
    permission: 'workspace',
    params: FolderWorkspaceDelete,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind === 'mobile' && (params.runHooks || params.allowFailedArchiveHook)) {
        throw new InvalidArgumentError(
          'Review the archive command or use the desktop to override removal checks.'
        )
      }
      assertWorkspaceNotHeldForRemoval(folderWorkspaceKey(params.folderWorkspaceId))
      return runtime.deleteFolderWorkspace(params.folderWorkspaceId, {
        ...params,
        ...(clientKind === 'mobile' && params.approvedArchiveHash
          ? { requireArchiveApproval: true }
          : {})
      })
    }
  }),
  defineMethod({
    name: 'folderWorkspace.getPathStatus',
    permission: 'workspace',
    params: FolderWorkspacePathStatus,
    handler: async (params, { runtime }) => ({
      status: await runtime.getFolderWorkspacePathStatus(params)
    })
  })
]
