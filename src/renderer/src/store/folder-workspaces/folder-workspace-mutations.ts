import { assertWorkspaceAttachmentWriteCapability } from '../../runtime/runtime-workspace-attachment-capabilities'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments'
import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import { WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import {
  assertRuntimeEnvironmentCapability,
  callRuntimeRpc
} from '../../runtime/runtime-rpc-client'
import {
  runtimeTargetForOwnerEnvironment,
  getRuntimeTargetHostId
} from '../../runtime/runtime-client-target'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import { formatFolderWorkspaceCreateError } from '../../lib/folder-workspace-path-status'
import {
  findFolderWorkspaceOwner,
  getExecutionHostIdForFolderWorkspace
} from '@/lib/folder-workspace-runtime-owner'
import { FolderWorkspaceUpdateCoordinator } from '../slices/folder-workspace-update-coordinator'
import type { FolderWorkspaceUpdates, RepoSlice } from '../repos/repo-state'
import { adoptFromEndpoint } from '../adopt-from-endpoint'
import { holdCreatedSidebarWorkspace } from '@/lib/sidebar-pending-layer'
import {
  folderWorkspaceOwnerTarget,
  folderWorkspaceUpdateInvalidatesPathStatus,
  mergeFolderWorkspaceUpdateResponse
} from './folder-workspace-routing'
import {
  getFolderWorkspaceUpdateIdentity,
  reconcileFailedFolderWorkspaceUpdate
} from './folder-workspace-catalog'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspace-execution-host'
import {
  captureWorkspaceChatDraftKeys,
  deleteWorkspaceChatDrafts
} from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import { confirmSharedFolderArchive } from '@/lib/ensure-hooks-confirmed'
import { warnIfArchiveHookDidNotRun } from '../slices/worktrees/teardown/archive-hook-warning-toast'
import { worktreeRemovalReplyTimeoutMs } from '../../../../shared/worktree/archive-hook-removal-gate'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import { toast } from 'sonner'
import { reviewSidebarWorkspaceRemoval, sidebarRemovalBlocker } from '@/lib/sidebar-removal-review'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import {
  pinFolderArchiveOwner,
  removeWithPairedFolderArchive
} from '../../runtime/paired-folder-archive'
import { isWorktreeRemovalReplyLost } from '../slices/worktrees/teardown/host-worktree-removal-state'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  FOLDER_ARCHIVE_REVIEW_VERSION,
  FOLDER_ARCHIVE_UNCONFIRMED,
  FOLDER_ARCHIVE_UNSUPPORTED
} from '../../../../shared/rpc-contract/folder-archive-review'

export type FolderWorkspaceUpdateField = keyof FolderWorkspaceUpdates

export type FolderWorkspaceUpdateCoordinatorInstance =
  FolderWorkspaceUpdateCoordinator<FolderWorkspaceUpdateField>

export type RepoSliceGet = Parameters<StateCreator<AppState>>[1]

export const folderWorkspaceUpdateCoordinators = new WeakMap<
  RepoSliceGet,
  FolderWorkspaceUpdateCoordinatorInstance
>()

export function getFolderWorkspaceUpdateCoordinator(
  get: RepoSliceGet
): FolderWorkspaceUpdateCoordinatorInstance {
  const existing = folderWorkspaceUpdateCoordinators.get(get)
  if (existing) {
    return existing
  }
  const created = new FolderWorkspaceUpdateCoordinator<FolderWorkspaceUpdateField>()
  folderWorkspaceUpdateCoordinators.set(get, created)
  return created
}

export function createFolderWorkspaceMutationActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'createFolderWorkspace' | 'updateFolderWorkspace' | 'deleteFolderWorkspace'> {
  const pendingFolderRemovals = new Set<string>()
  return {
    createFolderWorkspace: async (args, options) => {
      try {
        // Why: a new folder has no row yet, so creation goes to the host the caller picked.
        const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
        await assertWorkspaceAttachmentWriteCapability(target, args)
        if (
          target.kind === 'environment' &&
          (args.linkedTask?.provider === 'jira' ||
            args.linkedTaskSourceContext?.provider === 'jira')
        ) {
          await assertRuntimeEnvironmentCapability(
            target.environmentId,
            WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
            'Update the remote runtime to link Jira'
          )
        }
        const workspace =
          target.kind === 'local'
            ? await window.api.folderWorkspaces.create(args)
            : (
                await callRuntimeRpc<{ folderWorkspace: FolderWorkspace }>(
                  target,
                  'folderWorkspace.create',
                  args,
                  { timeoutMs: 15_000 }
                )
              ).folderWorkspace
        const { projectGroups } = get()
        const ownedWorkspace = adoptFromEndpoint(target, {
          kind: 'folderWorkspace',
          row: workspace,
          resolveOwnHostId: (row) => getFolderWorkspaceHostId(row, projectGroups)
        })
        set((s) => ({
          folderWorkspaces: [ownedWorkspace, ...s.folderWorkspaces],
          folderWorkspacePathStatuses: {}
        }))
        holdCreatedSidebarWorkspace({ folderWorkspace: ownedWorkspace })
        return ownedWorkspace
      } catch (err) {
        console.error('Failed to create folder workspace:', err)
        const { title, description } = formatFolderWorkspaceCreateError(err)
        throw new Error(`${title}. ${description}`)
      }
    },

    updateFolderWorkspace: async (folderWorkspaceId, updates, options) => {
      const folderWorkspaceUpdates = getFolderWorkspaceUpdateCoordinator(get)
      const state = get()
      const executionHostId =
        options?.executionHostId ??
        (state.activeWorktreeId === folderWorkspaceKey(folderWorkspaceId)
          ? (state.activeWorkspaceExecutionHostId ?? undefined)
          : undefined)
      const existingWorkspace = findFolderWorkspaceOwner(state, folderWorkspaceId, executionHostId)
      if (!existingWorkspace) {
        return false
      }
      // Why: owner-scoped mutations must not follow whichever runtime happens to be focused.
      const target = folderWorkspaceOwnerTarget(state, folderWorkspaceId, executionHostId)
      if (!target) {
        return false
      }
      const ownerHostId = executionHostId ?? getRuntimeTargetHostId(target)
      const sourceWorkspace = state.folderWorkspaces.find(
        (workspace) =>
          workspace.id === folderWorkspaceId &&
          getFolderWorkspaceHostId(workspace, state.projectGroups) === ownerHostId
      )
      if (
        updates.linkedItems !== undefined &&
        updates.linkedItemsBase === undefined &&
        sourceWorkspace
      ) {
        updates = {
          ...updates,
          linkedItemsBase: getWorkspaceAttachments({
            linkedItems: sourceWorkspace.linkedItems,
            linkedWorkItem: sourceWorkspace.linkedTask,
            linkedTaskSourceContext: sourceWorkspace.linkedTaskSourceContext
          })
        }
      }
      const updateIdentity = getFolderWorkspaceUpdateIdentity(ownerHostId, folderWorkspaceId)
      if (target.kind === 'environment' && updates.linkedItems !== undefined) {
        await assertWorkspaceAttachmentWriteCapability(target, updates)
      }
      // Why: same gate as folderWorkspace.create — an older paired runtime would drop the Jira link silently.
      if (
        target.kind === 'environment' &&
        (updates.linkedTask?.provider === 'jira' ||
          updates.linkedTaskSourceContext?.provider === 'jira')
      ) {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
          'Update the remote runtime to link Jira'
        )
      }
      const updateTicket = folderWorkspaceUpdates.begin(
        updateIdentity,
        Object.keys(updates) as FolderWorkspaceUpdateField[]
      )
      try {
        const updated =
          target.kind === 'local'
            ? await window.api.folderWorkspaces.update({ folderWorkspaceId, updates })
            : (
                await callRuntimeRpc<{ folderWorkspace: FolderWorkspace | null }>(
                  target,
                  'folderWorkspace.update',
                  { folderWorkspaceId, updates },
                  { timeoutMs: 15_000 }
                )
              ).folderWorkspace
        if (!updated) {
          await reconcileFailedFolderWorkspaceUpdate({
            target,
            folderWorkspaceId,
            updateIdentity,
            ownerHostId,
            ticket: updateTicket,
            coordinator: folderWorkspaceUpdates,
            set,
            get
          })
          return false
        }
        if (
          (updates.diffComments !== undefined && updated.diffComments === undefined) ||
          (updates.linkedItems !== undefined && updated.linkedItems === undefined)
        ) {
          // Older hosts can strip optional fields; reconcile instead of reporting an unsaved edit.
          await reconcileFailedFolderWorkspaceUpdate({
            target,
            folderWorkspaceId,
            updateIdentity,
            ownerHostId,
            ticket: updateTicket,
            coordinator: folderWorkspaceUpdates,
            set,
            get
          })
          return false
        }
        const latestFields = folderWorkspaceUpdates.latestFields(updateIdentity, updateTicket)
        const catalogChanged = folderWorkspaceUpdates.catalogChanged(updateIdentity, updateTicket)
        if (latestFields.length > 0) {
          set((s) => ({
            folderWorkspaces: s.folderWorkspaces.map((workspace) =>
              workspace.id === folderWorkspaceId &&
              getFolderWorkspaceHostId(workspace, s.projectGroups) === ownerHostId
                ? mergeFolderWorkspaceUpdateResponse(workspace, updated, latestFields, {
                    rejectOlderResponse: catalogChanged
                  })
                : workspace
            ),
            ...(folderWorkspaceUpdateInvalidatesPathStatus(latestFields)
              ? { folderWorkspacePathStatuses: {} }
              : {})
          }))
        }
        return true
      } catch (err) {
        console.error('Failed to update folder workspace:', err)
        await reconcileFailedFolderWorkspaceUpdate({
          target,
          folderWorkspaceId,
          updateIdentity,
          ownerHostId,
          ticket: updateTicket,
          coordinator: folderWorkspaceUpdates,
          set,
          get
        })
        return false
      } finally {
        folderWorkspaceUpdates.finish(updateIdentity, updateTicket)
      }
    },

    deleteFolderWorkspace: async (folderWorkspaceId, options) => {
      const state = get()
      const executionHostId = options?.executionHostId
      const workspace = findFolderWorkspaceOwner(state, folderWorkspaceId, executionHostId)
      if (!workspace) {
        return false
      }
      const ownerHostId = getExecutionHostIdForFolderWorkspace(
        state,
        folderWorkspaceId,
        executionHostId
      )
      const target = folderWorkspaceOwnerTarget(state, folderWorkspaceId, executionHostId)
      if (!target) {
        return false
      }
      const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
      // Why before the host call: its announcement can start a refresh that drops these tabs.
      const chatDraftKeys = captureWorkspaceChatDraftKeys(state, [
        { workspaceId: workspaceKey, executionHostId: ownerHostId }
      ])
      const removalKey = `${ownerHostId}\0${folderWorkspaceId}`
      if (pendingFolderRemovals.has(removalKey)) {
        return false
      }
      pendingFolderRemovals.add(removalKey)
      let requestedArchive = false
      try {
        const sidebarReview = options?.reviewSidebarRemoval
          ? await reviewSidebarWorkspaceRemoval(
              { id: workspaceKey, executionHostId: ownerHostId },
              get
            )
          : undefined
        if (sidebarReview && sidebarReview.status !== 'clear') {
          toast.error(sidebarRemovalBlocker(sidebarReview.status))
          return false
        }
        const group = state.projectGroups.find(
          (row) =>
            row.id === workspace.projectGroupId && getRepoExecutionHostId(row) === ownerHostId
        )
        const reviewedFolder = {
          folderPath: workspace.folderPath,
          registeredAt: workspace.createdAt,
          projectGroupId: workspace.projectGroupId
        }
        const script = group?.folderScripts?.archive.trim()
        const pin =
          script && target.kind === 'environment' ? await pinFolderArchiveOwner(target) : undefined
        const capability =
          pin &&
          (await callRuntimeRpc<{
            supportsFolderScripts?: boolean
            folderArchiveReviewVersion?: number
          }>(target, 'projectGroup.list', undefined, { ...pin, timeoutMs: 15_000 }))
        const approvedArchiveHash = script
          ? await confirmSharedFolderArchive(state, group?.name ?? folderWorkspaceId, script)
          : undefined
        requestedArchive = Boolean(approvedArchiveHash)
        const assertCurrent = () => {
          sidebarReview?.assertCurrent()
          const current = findFolderWorkspaceOwner(get(), folderWorkspaceId, executionHostId)
          const currentTarget = folderWorkspaceOwnerTarget(
            get(),
            folderWorkspaceId,
            executionHostId
          )
          if (
            !current ||
            currentTarget?.kind !== target.kind ||
            (target.kind === 'environment' &&
              currentTarget?.kind === 'environment' &&
              currentTarget.environmentId !== target.environmentId) ||
            getExecutionHostIdForFolderWorkspace(get(), folderWorkspaceId, executionHostId) !==
              ownerHostId ||
            current.folderPath !== reviewedFolder.folderPath ||
            current.createdAt !== reviewedFolder.registeredAt ||
            current.projectGroupId !== reviewedFolder.projectGroupId
          ) {
            throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
          }
        }
        assertCurrent()
        let result: boolean | ({ deleted: boolean } & RemoveWorktreeResult)
        if (sidebarReview && (target.kind === 'environment' || isPairedWebClientWindow())) {
          if (
            approvedArchiveHash &&
            capability?.folderArchiveReviewVersion !== FOLDER_ARCHIVE_REVIEW_VERSION
          ) {
            throw new Error(FOLDER_ARCHIVE_UNSUPPORTED)
          }
          result = await callRuntimeRpc<{ deleted: boolean } & RemoveWorktreeResult>(
            target,
            'workspaceCleanup.commitSidebarRemoval',
            {
              workspaceId: workspaceKey,
              receipt: sidebarReview.receipt,
              ...(approvedArchiveHash
                ? {
                    approvedFolderArchiveHash: approvedArchiveHash,
                    folderArchiveTarget: reviewedFolder
                  }
                : {})
            },
            {
              ...pin,
              beforeSend: assertCurrent,
              timeoutMs: worktreeRemovalReplyTimeoutMs(requestedArchive)
            }
          )
        } else if (target.kind === 'local') {
          result = await window.api.folderWorkspaces.delete({
            folderWorkspaceId,
            ...(approvedArchiveHash
              ? { approvedArchiveHash, folderArchiveTarget: reviewedFolder }
              : {}),
            ...(script ? { includeArchiveResult: true } : {}),
            ...(sidebarReview ? { sidebarRemovalReceipt: sidebarReview.receipt } : {})
          })
        } else if (approvedArchiveHash) {
          if (
            !pin ||
            capability?.supportsFolderScripts !== true ||
            capability.folderArchiveReviewVersion !== FOLDER_ARCHIVE_REVIEW_VERSION
          ) {
            throw new Error(FOLDER_ARCHIVE_UNSUPPORTED)
          }
          const receipt = await removeWithPairedFolderArchive(
            target,
            pin,
            {
              workspace: { kind: 'group-folder', id: folderWorkspaceId },
              approvedHash: approvedArchiveHash,
              target: reviewedFolder
            },
            { timeoutMs: worktreeRemovalReplyTimeoutMs(true), beforeSend: assertCurrent }
          )
          result = { ...receipt, deleted: true }
        } else {
          result = await callRuntimeRpc<{ deleted: boolean } & RemoveWorktreeResult>(
            target,
            'folderWorkspace.delete',
            { folderWorkspaceId },
            { ...pin, beforeSend: assertCurrent, timeoutMs: 15_000 }
          )
        }
        if (typeof result === 'boolean' ? !result : !result?.deleted) {
          return false
        }
        warnIfArchiveHookDidNotRun(
          typeof result === 'boolean' ? undefined : result,
          false,
          undefined,
          requestedArchive
        )
        set((s) => ({
          folderWorkspaces: s.folderWorkspaces.filter(
            (workspace) =>
              workspace.id !== folderWorkspaceId ||
              workspace.createdAt !== reviewedFolder.registeredAt ||
              workspace.folderPath !== reviewedFolder.folderPath ||
              getFolderWorkspaceHostId(workspace, s.projectGroups) !== ownerHostId
          ),
          folderWorkspacePathStatuses: {}
        }))
        if (!get().folderWorkspaces.some((workspace) => workspace.id === folderWorkspaceId)) {
          // Folder workspaces use the same browser registry key as worktrees;
          // tear down Chromium guests before purging the remaining renderer state.
          await Promise.resolve(get().shutdownWorktreeBrowsers(workspaceKey))
          // Why here too: a server-hosted folder's local pages use this desktop's profile, which the server can't reach.
          void get().deleteManagedBrowserSessionProfile({ kind: 'worktree', id: workspaceKey })
          get().purgeWorktreeTerminalState([workspaceKey])
          deleteWorkspaceChatDrafts(chatDraftKeys)
        }
        return true
      } catch (err) {
        console.error('Failed to delete folder workspace:', err)
        if (requestedArchive || options?.reviewSidebarRemoval) {
          toast.warning(
            isWorktreeRemovalReplyLost(err)
              ? FOLDER_ARCHIVE_UNCONFIRMED
              : err instanceof Error
                ? err.message
                : FOLDER_ARCHIVE_UNCONFIRMED
          )
        }
        return false
      } finally {
        pendingFolderRemovals.delete(removalKey)
      }
    }
  }
}
