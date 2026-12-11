import type { AppState } from '../types'
import type { DiffComment } from '../../../../shared/diff-comment-types'
import type { DiffCommentChanges } from '../../../../shared/diff-comment-changes'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import { callRuntimeRpc } from '../../runtime/runtime-rpc-client'
import { runtimeTargetForWorkspaceOwner } from '@/lib/resolve-owner'
import { writeRuntimeWorktreeNoteChanges } from '../../runtime/runtime-worktree-note-write'
import { getRuntimeEnvironmentRevision } from '../../runtime/runtime-environment-revision'
import {
  getExecutionHostIdForFolderWorkspace,
  getRuntimeEnvironmentIdForFolderWorkspace
} from '@/lib/folder-workspace-runtime-owner'
import { callHostRoute } from '@/runtime/host-route-call'
import { hostRouteForAuthority } from '@/runtime/runtime-client-target'

export async function writeFolderDiffCommentsToHost(
  state: AppState,
  folderWorkspaceId: string,
  diffComments: DiffComment[],
  diffCommentChanges: DiffCommentChanges,
  folderExecutionHostId?: ExecutionHostId
): Promise<void> {
  const executionHostId =
    folderExecutionHostId ?? getExecutionHostIdForFolderWorkspace(state, folderWorkspaceId)
  const runtimeEnvironmentId = getRuntimeEnvironmentIdForFolderWorkspace(
    state,
    folderWorkspaceId,
    executionHostId
  )
  // Older hosts strip the delta and still accept the original complete list.
  const updates = { diffComments, diffCommentChanges }
  const updated = runtimeEnvironmentId
    ? (
        await callHostRoute<{ folderWorkspace: FolderWorkspace | null }>(
          // Why local: the folder's catalog row lives on the server even when it names an SSH target.
          hostRouteForAuthority({
            endpoint: { kind: 'environment', environmentId: runtimeEnvironmentId },
            at: 'local'
          }),
          'folderWorkspace.update',
          { folderWorkspaceId, updates },
          { timeoutMs: 15_000 }
        )
      ).folderWorkspace
    : await window.api.folderWorkspaces.update({
        folderWorkspaceId,
        updates
      })
  if (!updated?.diffComments) {
    throw new Error('Failed to persist folder workspace review notes')
  }
}

export async function writeWorktreeDiffCommentsToHost(
  state: AppState,
  worktreeId: string,
  changes: DiffCommentChanges,
  writeHostId?: ExecutionHostId
): Promise<void> {
  const target = runtimeTargetForWorkspaceOwner(state, {
    workspaceId: worktreeId,
    hostId: writeHostId
  })
  if (!target) {
    throw new Error('The workspace host is unresolved; review notes were not saved.')
  }
  if (target.kind === 'local') {
    const meta = await window.api.worktrees.updateMeta({
      worktreeId,
      ...(writeHostId ? { executionHostId: writeHostId } : {}),
      updates: {},
      diffCommentChanges: changes
    })
    // Why: main answers null when it refuses or drops the write; reporting success would lose the notes.
    if (!meta) {
      throw new Error('This computer did not save the review notes.')
    }
    return
  }
  const revision = getRuntimeEnvironmentRevision(target.environmentId)
  await writeRuntimeWorktreeNoteChanges(worktreeId, changes, (params) =>
    callRuntimeRpc(target, 'worktree.set', params, {
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision: revision
    })
  )
}
