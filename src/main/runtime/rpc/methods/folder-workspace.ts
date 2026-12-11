import { defineMethod, InvalidArgumentError } from '../core'
import type { WorktreeArchiveWarningCode } from '../../../../shared/runtime-worktree-contracts'
import { resolveRpcWorkspaceCreatorProvenance } from '../workspace-creator-context'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import { assertWorkspaceNotHeldForRemoval } from '../../../workspace-cleanup-holds'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  ReviewedFolderArchiveRemoval
} from '../../../../shared/rpc-contract/folder-archive-review'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  DirectFolderWorkspaceCreate,
  FolderWorkspaceDelete,
  FolderWorkspacePathStatus,
  FolderWorkspaceUpdate
} from '../../../../shared/rpc-contract/folder-workspace-params'
import { runWorkspaceCreateOperation } from './workspace-create-operation'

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
    params: DirectFolderWorkspaceCreate,
    handler: async (params, context) =>
      runWorkspaceCreateOperation(context, 'folderWorkspace.create', params, async () => {
        const { operationId: _operationId, ...input } = params
        return {
          folderWorkspace: await context.runtime.createFolderWorkspace({
            ...input,
            creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context)
          })
        }
      })
  }),
  defineMethod({
    name: 'folderWorkspace.createReplay',
    permission: 'workspace',
    params: DirectFolderWorkspaceCreate,
    handler: async (params, context) =>
      runWorkspaceCreateOperation(context, 'folderWorkspace.create', params)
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
  // Older hosts must refuse this method rather than strip review fields and remove anyway.
  defineMethod({
    name: 'folderWorkspace.removeReviewed',
    permission: 'workspace',
    params: ReviewedFolderArchiveRemoval,
    handler: async ({ runtimeId, approvedHash, target, workspace }, { runtime, clientKind }) => {
      if (runtimeId !== runtime.getRuntimeId()) {
        throw new InvalidArgumentError(FOLDER_ARCHIVE_REVIEW_CHANGED)
      }
      let result: RemoveWorktreeResult
      let removed: boolean
      if (workspace.kind === 'group-folder') {
        assertWorkspaceNotHeldForRemoval(folderWorkspaceKey(workspace.id))
        const folder = await runtime.deleteFolderWorkspace(workspace.id, {
          approvedArchiveHash: approvedHash,
          folderArchiveTarget: target
        })
        result = folder
        removed = folder.deleted
      } else {
        if (clientKind === 'mobile' && workspace.allowFailedArchiveHook) {
          throw new InvalidArgumentError('Use the desktop to override removal checks.')
        }
        result = await runtime.removeManagedWorktree(`id:${workspace.id}`, {
          hostId: LOCAL_EXECUTION_HOST_ID,
          runHooks: true,
          approvedFolderArchiveHash: approvedHash,
          folderArchiveTarget: target,
          allowFailedArchiveHook: workspace.allowFailedArchiveHook
        })
        removed = result.removing !== true
      }
      return {
        ...result,
        removed,
        folderArchiveExecution:
          result.archiveHookRan === true
            ? ('completed' as const)
            : result.archiveHookSkipped
              ? ('not-executed' as const)
              : ('unknown' as const)
      }
    }
  }),
  defineMethod({
    name: 'folderWorkspace.getPathStatus',
    permission: 'workspace',
    params: FolderWorkspacePathStatus,
    handler: async (params, { runtime, clientKind }) => ({
      status:
        clientKind === 'runtime' &&
        params.scope === 'folder-workspace' &&
        params.includeArchiveReview
          ? await runtime.getFolderWorkspacePathStatus(params, true)
          : await runtime.getFolderWorkspacePathStatus(params)
    })
  })
]
