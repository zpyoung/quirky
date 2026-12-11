import { showNestedWorktreePreservedBranchesToast } from '@/components/sidebar/nested-worktree-preserved-branches-toast'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../../../shared/execution-host'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import { callRuntimeRpc } from '../../../../runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { toRuntimeWorktreeSelector } from '../../../../runtime/runtime-worktree-selector'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import type { RemoveWorktreeOptions } from '../../worktree-removal-options'
import { warnIfDetachedCommitsNotSaved } from './unsaved-detached-commits-toast'
import type { WorktreeSliceGet } from '../listing/worktree-slice-types'
import {
  isWorktreeRemovalReplyLost,
  settleLostWorktreeRemovalReply
} from './host-worktree-removal-state'
import { worktreeRemovalReplyTimeoutMs } from '../../../../../../shared/worktree/archive-hook-removal-gate'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  FOLDER_ARCHIVE_UNCONFIRMED,
  type FolderArchiveTarget
} from '../../../../../../shared/rpc-contract/folder-archive-review'
import {
  removeWithPairedFolderArchive,
  type FolderArchiveOwnerPin
} from '../../../../runtime/paired-folder-archive'

/**
 * Sends the destructive removal over whichever transport owns this workspace.
 *
 * `hostId` rides every branch: local main resolves the owner from it, and the
 * runtime RPC needs it because a `repoId::path` selector alone repeats across
 * hosts (STA-4343).
 */
export async function dispatchWorktreeRemoval(args: {
  worktreeId: string
  hostId: ExecutionHostId | undefined
  force: boolean | undefined
  skipArchive: boolean
  approvedArchiveHash?: string
  approvedFolderArchiveHash?: string
  folderArchiveTarget?: FolderArchiveTarget
  folderArchiveOwnerPin?: FolderArchiveOwnerPin
  get: WorktreeSliceGet
  target: RuntimeClientTarget
  options: RemoveWorktreeOptions | undefined
  /** Re-checks mid-flight ownership immediately before the destructive call. */
  assertCurrent: () => void
}): Promise<RemoveWorktreeResult> {
  try {
    const result = await requestWorktreeRemoval(args)
    showNestedWorktreePreservedBranchesToast(result?.nestedPreservedBranches)
    warnIfDetachedCommitsNotSaved(result)
    return result
  } catch (error) {
    if (args.options?.mode === 'forget-local' || !isWorktreeRemovalReplyLost(error)) {
      throw error
    }
    // Why: the host may still be deleting; its listing answers what the lost reply would have.
    try {
      await settleLostWorktreeRemovalReply(args.get, {
        worktreeId: args.worktreeId,
        hostId: args.hostId,
        replyError: error
      })
    } catch (settlementError) {
      if (args.approvedFolderArchiveHash) {
        throw new Error(FOLDER_ARCHIVE_UNCONFIRMED, { cause: settlementError })
      }
      throw settlementError
    }
    return {}
  }
}

async function requestWorktreeRemoval(
  args: Parameters<typeof dispatchWorktreeRemoval>[0]
): Promise<RemoveWorktreeResult> {
  const { worktreeId, hostId, force, skipArchive, target, options } = args
  const forgetLocalOnly = options?.mode === 'forget-local'
  const snapshotPruneBatch = options?.snapshotPruneBatchId
    ? { snapshotPruneBatchId: options.snapshotPruneBatchId }
    : {}
  if (forgetLocalOnly) {
    return window.api.worktrees.forgetLocal({ worktreeId, hostId, ...snapshotPruneBatch })
  }
  const beforeSend = () => {
    args.assertCurrent()
    options?.assertBeforeDispatch?.()
  }
  if (target.kind === 'local' && !(options?.sidebarRemovalReceipt && isPairedWebClientWindow())) {
    beforeSend()
    return window.api.worktrees.remove({
      worktreeId,
      hostId,
      force,
      ...(options?.approvedNestedWorktrees
        ? {
            approvedNestedWorktrees: options.approvedNestedWorktrees,
            ...(options.sidebarNestedRemovalReceipts
              ? { sidebarNestedRemovalReceipts: options.sidebarNestedRemovalReceipts }
              : {})
          }
        : {}),
      ...(options?.workspaceCleanupReceipt
        ? { workspaceCleanupReceipt: options.workspaceCleanupReceipt }
        : {}),
      ...(options?.sidebarRemovalReceipt
        ? { sidebarRemovalReceipt: options.sidebarRemovalReceipt }
        : {}),
      allowUnverifiedPtyStop: options?.allowUnverifiedPtyStop === true,
      allowFailedArchiveHook: options?.allowFailedArchiveHook === true,
      skipArchive,
      ...(args.approvedArchiveHash !== undefined
        ? { approvedArchiveHash: args.approvedArchiveHash }
        : {}),
      ...(args.approvedFolderArchiveHash
        ? {
            approvedFolderArchiveHash: args.approvedFolderArchiveHash,
            folderArchiveTarget: args.folderArchiveTarget
          }
        : {}),
      ...snapshotPruneBatch
    })
  }
  if (options?.approvedNestedWorktrees) {
    throw new Error(
      'Nested worktree deletion is not supported by this runtime. Delete its children individually first.'
    )
  }
  if (options?.sidebarRemovalReceipt) {
    return callRuntimeRpc<RemoveWorktreeResult>(
      target,
      'workspaceCleanup.commitSidebarRemoval',
      {
        workspaceId: worktreeId,
        receipt: options.sidebarRemovalReceipt,
        force,
        runHooks: !skipArchive,
        allowUnverifiedPtyStop: options.allowUnverifiedPtyStop === true,
        allowFailedArchiveHook: options.allowFailedArchiveHook === true,
        approvedArchiveHash: args.approvedArchiveHash,
        approvedFolderArchiveHash: args.approvedFolderArchiveHash,
        folderArchiveTarget: args.folderArchiveTarget
      },
      {
        timeoutMs: worktreeRemovalReplyTimeoutMs(!skipArchive),
        beforeSend,
        ...args.folderArchiveOwnerPin
      }
    )
  }
  if (args.approvedFolderArchiveHash && target.kind === 'environment') {
    if (
      !args.folderArchiveOwnerPin ||
      !args.folderArchiveTarget ||
      options?.workspaceCleanupReceipt
    ) {
      throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
    }
    return removeWithPairedFolderArchive(
      target,
      args.folderArchiveOwnerPin,
      {
        workspace: {
          kind: 'folder',
          id: worktreeId,
          allowFailedArchiveHook: options?.allowFailedArchiveHook
        },
        approvedHash: args.approvedFolderArchiveHash,
        target: args.folderArchiveTarget
      },
      { timeoutMs: worktreeRemovalReplyTimeoutMs(true), beforeSend }
    )
  }
  const effectiveHostId =
    options?.sameIdSurvivingHostId != null ? hostId : qualifyRuntimeCallHost(target, hostId)
  return callRuntimeRpc<RemoveWorktreeResult>(
    target,
    options?.workspaceCleanupReceipt ? 'workspaceCleanup.removeReviewed' : 'worktree.rm',
    {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      ...(effectiveHostId ? { hostId: effectiveHostId } : {}),
      force,
      ...(options?.workspaceCleanupReceipt ? { receipt: options.workspaceCleanupReceipt } : {}),
      allowUnverifiedPtyStop: options?.allowUnverifiedPtyStop === true,
      // Why only when set, unlike the IPC branch: this crosses a version boundary, and a host
      // that predates the gate drops unknown params silently. Send it when it means something.
      ...(options?.allowFailedArchiveHook === true ? { allowFailedArchiveHook: true } : {}),
      ...(args.approvedArchiveHash !== undefined
        ? { approvedArchiveHash: args.approvedArchiveHash }
        : {}),
      runHooks: !skipArchive
    },
    {
      // Why (#19334): the host may run an archive hook before it decides anything, then waits for
      // Git's delete before it replies; outlast both when a hook can run.
      timeoutMs: worktreeRemovalReplyTimeoutMs(!skipArchive),
      beforeSend,
      ...args.folderArchiveOwnerPin
    }
  )
}

function qualifyRuntimeCallHost(
  target: RuntimeClientTarget,
  hostId: ExecutionHostId | undefined
): ExecutionHostId | undefined {
  const parsedHost = parseExecutionHostId(hostId)
  if (
    target.kind === 'environment' &&
    parsedHost?.kind === 'runtime' &&
    parsedHost.environmentId === target.environmentId
  ) {
    return undefined
  }
  return hostId
}
