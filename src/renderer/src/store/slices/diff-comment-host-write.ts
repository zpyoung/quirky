import type { AppState } from '../types'
import {
  applyDiffCommentChanges,
  type DiffCommentChanges
} from '../../../../shared/diff-comment-changes'
import type { DiffComment } from '../../../../shared/diff-comment-types'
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
import { captureHostIdentityFence, isHostIdentityFenceCurrent } from '../host-catalog-fencing'

export async function writeFolderDiffCommentsToHost(
  state: AppState,
  folderWorkspaceId: string,
  changes: DiffCommentChanges,
  folderExecutionHostId?: ExecutionHostId
): Promise<DiffComment[] | undefined> {
  const executionHostId =
    folderExecutionHostId ?? getExecutionHostIdForFolderWorkspace(state, folderWorkspaceId)
  const runtimeEnvironmentId = getRuntimeEnvironmentIdForFolderWorkspace(
    state,
    folderWorkspaceId,
    executionHostId
  )
  if (runtimeEnvironmentId) {
    // Why: the catalog row lives on the server even when it names an SSH target.
    const route = hostRouteForAuthority({
      endpoint: { kind: 'environment', environmentId: runtimeEnvironmentId },
      at: 'local'
    })
    const fence = captureHostIdentityFence(route)
    const update = (updates: {
      diffCommentChanges?: DiffCommentChanges
      diffComments?: DiffComment[]
    }) =>
      callHostRoute<{
        folderWorkspace: FolderWorkspace | null
        diffCommentChangesApplied?: true
        diffCommentDeliveryApplied?: true
      }>(route, 'folderWorkspace.update', { folderWorkspaceId, updates }, { timeoutMs: 15_000 })
    const result = await update({ diffCommentChanges: changes })
    if (result.folderWorkspace?.id === folderWorkspaceId) {
      if (changes.removeDelivered?.length) {
        if (result.diffCommentDeliveryApplied) {
          return result.folderWorkspace.diffComments
        }
        throw new Error('The host could not safely clear delivered notes.')
      }
      if (result.diffCommentChangesApplied) {
        return result.folderWorkspace.diffComments
      }
      if (!isHostIdentityFenceCurrent(fence)) {
        throw new Error('The workspace host changed; review notes were not saved.')
      }
      const diffComments = applyDiffCommentChanges(result.folderWorkspace.diffComments, changes)
      const saved = await update({ diffComments })
      if (saved.folderWorkspace?.id === folderWorkspaceId) {
        return saved.folderWorkspace.diffComments
      }
    }
  } else {
    const { folderWorkspace: updated } = await callRuntimeRpc<{
      folderWorkspace: FolderWorkspace | null
    }>({ kind: 'local' }, 'folderWorkspace.update', {
      folderWorkspaceId,
      updates: { diffCommentChanges: changes }
    })
    if (updated?.id === folderWorkspaceId) {
      return updated.diffComments
    }
  }
  throw new Error('Failed to persist folder workspace review notes')
}

export async function writeWorktreeDiffCommentsToHost(
  state: AppState,
  worktreeId: string,
  changes: DiffCommentChanges,
  writeHostId?: ExecutionHostId
): Promise<DiffComment[] | undefined> {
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
    return meta.diffComments
  }
  const revision = getRuntimeEnvironmentRevision(target.environmentId)
  const worktree = await writeRuntimeWorktreeNoteChanges(worktreeId, changes, (params) =>
    callRuntimeRpc(target, 'worktree.set', params, {
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision: revision
    })
  )
  return worktree?.diffComments
}
