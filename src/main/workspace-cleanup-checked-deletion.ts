import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import { errorMessage } from '../shared/error-message'
import { LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import type { WorkspaceCleanupEvaluation } from '../shared/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRunRow } from '../shared/workspace-cleanup-run'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import { readWorkspaceCleanupHold } from './workspace-cleanup-holds'

export function describeRemovalError(error: unknown): string {
  return errorMessage(error).split(/\r?\n/)[0] || 'Removal failed.'
}

export type RemovalOutcome = Pick<
  WorkspaceCleanupRunRow,
  'outcome' | 'reason' | 'keepCause' | 'waiting' | 'keptOnRecheck' | 'branchKept' | 'error'
>

/** Removes a workspace the re-check still approves; Git's own dirty-checkout refusal stays the last guard. */
export async function deleteCheckedWorkspace(args: {
  runtime: QuirkyRuntimeService
  workspace: WorkspaceCleanupWorkspace
  recheck: Extract<WorkspaceCleanupEvaluation, { action: 'delete' | 'archive' }>
  signal?: AbortSignal
  isCurrentGeneration?: () => boolean
}): Promise<RemovalOutcome> {
  const { runtime, workspace, recheck, signal } = args
  const { worktreeId, executionHostId } = workspace.ref
  if (signal?.aborted) {
    return { outcome: 'failed', error: 'Cleanup stopped before removing this workspace.' }
  }
  // A workstream or the avatar may claim the workspace between the re-check and the delete.
  const hold = readWorkspaceCleanupHold(worktreeId)
  if (hold) {
    return { outcome: 'kept', keepCause: hold, keptOnRecheck: true }
  }
  if (recheck.action === 'archive') {
    return { outcome: 'kept', reason: recheck.reason, keepCause: 'archive-unavailable' }
  }
  try {
    const prunableRegistration = workspace.input.git.prunableRegistration
    const result = await runtime.removeManagedWorktree(`id:${worktreeId}`, {
      hostId: executionHostId ?? LOCAL_EXECUTION_HOST_ID,
      waitForBackgroundRemoval: true,
      automaticCleanup: true,
      ...(prunableRegistration
        ? {
            prunableRegistration,
            assertCleanupCurrent: () => {
              signal?.throwIfAborted()
              if (args.isCurrentGeneration?.() === false) {
                throw new Error('Workspace cleanup settings or project ownership changed.')
              }
            }
          }
        : {})
    })
    return {
      outcome: 'removed',
      reason: recheck.reason,
      ...(result.preservedBranch ? { branchKept: result.preservedBranch.branchName } : {})
    }
  } catch (error) {
    return { outcome: 'failed', error: describeRemovalError(error) }
  }
}
