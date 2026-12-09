import { ipcMain } from 'electron'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { displayNameUpdatePinsLabel } from '../../../../shared/worktree/display-name-provenance'
import { parseExecutionHostId } from '../../../../shared/execution-host'
import {
  applyDiffCommentChanges,
  type DiffCommentChanges
} from '../../../../shared/diff-comment-changes'
import { DiffCommentChangesSchema } from '../../../../shared/diff-comment-schema'
import { stripQuirkyProvenanceMetaUpdates } from '../../../worktree-removal-safety'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { notifyWorktreesChanged } from '../../worktree-remote'
import { parseWorktreeId } from '../../worktree-logic'
import {
  writeWorktreeSortOrder,
  type WorktreeSortOrderRequest
} from '../../../persistence/worktree-sort-order-write'
import { readBranchRenameFailureOutputForDisplay } from '../../../agent-hooks/branch-rename-failure-output'
import { normalizeLinkedWorkItemFields } from '../ipc-context-schemas'
import { isRemovedFolderWorkspaceInstance } from '../../../folder-workspace-meta-presence'
import { resolveWorktreeMetaOwner } from '../../../persistence/host-qualified-worktree-meta'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import {
  isWslMoveSourceHost,
  isWslMoveWorkspaceBlocked,
  shouldDropWslMoveProjectUpdate,
  wslMoveProjectRefForWorkspace
} from '../../../persistence/moving-wsl-projects/wsl-move-scope-guard'

export function registerWorktreeMetadataHandlers(context: WorktreeIpcContext): void {
  const { mainWindow, store, runtime } = context
  ipcMain.handle(
    'worktrees:updateMeta',
    (
      _event,
      args: {
        worktreeId: string
        executionHostId?: string
        updates: Partial<WorktreeMeta> & { addTags?: string[]; removeTags?: string[] }
        diffCommentChanges?: DiffCommentChanges
      }
    ) => {
      const executionHostId =
        args.executionHostId === undefined
          ? undefined
          : parseExecutionHostId(args.executionHostId)?.id
      if (args.executionHostId !== undefined && !executionHostId) {
        throw new Error('Invalid execution host identity.')
      }
      if (
        isWslMoveSourceHost(executionHostId) &&
        shouldDropWslMoveProjectUpdate(
          store,
          wslMoveProjectRefForWorkspace(args.worktreeId),
          args.updates
        )
      ) {
        return null
      }
      const { addTags, removeTags, ...requestedUpdates } = args.updates
      const validatedUpdates = normalizeLinkedWorkItemFields(requestedUpdates)
      const updates =
        validatedUpdates.displayName !== undefined
          ? {
              ...validatedUpdates,
              // The host persists provenance; do not rely on renderer-authored metadata.
              displayNameIsPinned: displayNameUpdatePinsLabel(validatedUpdates.displayName),
              pendingFirstAgentMessageRename: false,
              firstAgentMessageRenameError: null
            }
          : validatedUpdates
      const sanitizedUpdates = stripQuirkyProvenanceMetaUpdates(updates)
      // Why: a late write from a terminal still bound to a removed folder workspace (#22712).
      if (isRemovedFolderWorkspaceInstance(store, args.worktreeId, executionHostId)) {
        return null
      }
      const target = executionHostId
        ? hostWorktreeTarget({ id: args.worktreeId, hostId: executionHostId })
        : resolveWorktreeMetaOwner(store, args.worktreeId)
      if (!target) {
        return null
      }
      const qualifiedMeta = store.getWorktreeMetaForHost?.(target.id, target.hostId)
      const existingMeta = qualifiedMeta ?? store.getWorktreeMeta(target.id)
      // The host owns port allocation, so a client never writes a block.
      const { portBlock: _clientPortBlock, ...clientUpdates } = sanitizedUpdates
      const meta = store.setWorktreeMeta(target, {
        ...clientUpdates,
        ...(args.diffCommentChanges
          ? {
              diffComments: applyDiffCommentChanges(
                store.getWorktreeMetaForHost
                  ? qualifiedMeta?.diffComments
                  : existingMeta?.diffComments,
                DiffCommentChangesSchema.parse(args.diffCommentChanges)
              )
            }
          : {}),
        ...(addTags?.length || removeTags?.length
          ? {
              tags: store.assignWorktreeTags(existingMeta?.tags, {
                add: addTags,
                remove: removeTags
              })
            }
          : {})
      })
      // Do NOT notify here: renderer already applied this optimistically; a notification would re-sort the sidebar (bug PR #209).
      const archivedNow = args.updates.isArchived === true && existingMeta?.isArchived !== true
      if (
        args.updates.displayName !== undefined ||
        args.updates.isArchived !== undefined ||
        addTags !== undefined ||
        removeTags !== undefined
      ) {
        // Why: remote clients have no optimistic rename and stopped polling titles, so push a remote-only invalidation; gate on the fields remote rows show so per-click isUnread updates stay event-free.
        runtime.notifyWorktreesChangedForRemoteClients(getRepoIdFromWorktreeId(args.worktreeId))
      }
      if (archivedNow) {
        // Best effort: the flag is saved, and the renderer's own archive flow also sleeps.
        void Promise.resolve()
          .then(() => runtime.sleepManagedWorktree(`id:${args.worktreeId}`))
          .catch(() => undefined)
      }
      return meta
    }
  )

  ipcMain.handle('worktrees:listLineage', async () => {
    await runtime.hydrateInferredWorktreeLineage()
    return {
      lineage: store.getAllWorktreeLineage(),
      workspaceLineage: store.getAllWorkspaceLineage()
    }
  })

  ipcMain.handle(
    'worktrees:updateLineage',
    async (_event, args: { worktreeId: string; parentWorktreeId?: string; noParent?: boolean }) => {
      await runtime.updateManagedWorktreeMeta(args.worktreeId, {
        lineage:
          args.noParent === true
            ? { noParent: true }
            : args.parentWorktreeId
              ? { parentWorktree: `id:${args.parentWorktreeId}` }
              : undefined
      })
      notifyWorktreesChanged(mainWindow, parseWorktreeId(args.worktreeId).repoId)
      return store.getWorktreeLineage(args.worktreeId) ?? null
    }
  )

  ipcMain.handle('worktrees:persistSortOrder', (_event, args: WorktreeSortOrderRequest) => {
    if (!Array.isArray(args?.orderedIds) || args.orderedIds.length === 0) {
      return
    }
    writeWorktreeSortOrder(
      store,
      args,
      (worktreeId) => isWslMoveWorkspaceBlocked(store, worktreeId),
      Date.now()
    )
  })

  ipcMain.handle(
    'worktrees:getBranchRenameFailureOutput',
    (_event, args: { worktreeId: string }) => {
      if (typeof args?.worktreeId !== 'string' || args.worktreeId.length === 0) {
        return null
      }
      return readBranchRenameFailureOutputForDisplay(args.worktreeId)
    }
  )
}
