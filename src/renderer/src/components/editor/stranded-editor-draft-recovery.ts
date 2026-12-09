import { useAppStore } from '@/store'
import type { PersistedOpenFile } from '../../../../shared/workspace-session-state-types'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance,
  getEditorFileOperationContext
} from '@/lib/editor-file-operation-owner'
import { createUntitledMarkdownFile } from '@/lib/create-untitled-markdown'
import { recordSelfWrite, SELF_WRITE_REMOTE_TTL_MS } from './editor-self-write-registry'

let moving = false
let rerunRequested = false
let unsubscribe: (() => void) | null = null

/** Moves drafts of workspaces gone at startup into dirty untitled tabs of the active workspace; failures stay stranded and retry when the active workspace, its host or a host connection changes. */
export function recoverStrandedEditorDrafts(): void {
  if (Object.keys(useAppStore.getState().strandedEditorDrafts).length === 0) {
    return
  }
  void moveStrandedDrafts()
  if (!unsubscribe) {
    unsubscribe = useAppStore.subscribe((state, prev) => {
      if (
        state.activeWorktreeId !== prev.activeWorktreeId ||
        state.activeWorkspaceExecutionHostId !== prev.activeWorkspaceExecutionHostId ||
        state.sshConnectionStates !== prev.sshConnectionStates ||
        state.sshStateByEnvironment !== prev.sshStateByEnvironment
      ) {
        void moveStrandedDrafts()
      }
    })
  }
}

async function reopenAsDirtyDraft(filePath: string, content: string): Promise<void> {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  if (!worktreeId) {
    throw new Error('No active workspace')
  }
  const operationProvenance = captureEditorFileOperationProvenance(
    state,
    worktreeId,
    undefined,
    false
  )
  // Provenance ownership keeps a same-ID workspace on another host from supplying the recovery path.
  const ownerHostId = operationProvenance.generation.route.executionHostId
  const activeHostId = state.activeWorkspaceExecutionHostId
  const worktree = state.getKnownWorktreeById(worktreeId, ownerHostId ?? activeHostId ?? undefined)
  if (!worktree || (ownerHostId && activeHostId && activeHostId !== ownerHostId)) {
    throw new Error('Active workspace owner is ambiguous')
  }
  const context = getEditorFileOperationContext(
    state,
    { worktreeId, operationProvenance },
    worktree.path
  )
  const fileInfo = await createUntitledMarkdownFile(
    worktree.path,
    worktreeId,
    context.connectionId,
    context.target,
    {
      recoveredDocument: { originalPath: filePath },
      operationProvenance,
      expectedSshConnectionGeneration: context.expectedSshConnectionGeneration,
      expectedSshTargetId: context.expectedSshTargetId,
      expectedExecutionHostId: context.expectedExecutionHostId,
      assertOperationCurrent: () =>
        assertEditorFileOperationCurrent(useAppStore.getState(), worktreeId, operationProvenance)
    }
  )
  const store = useAppStore.getState()
  const fileId = store.openFile(fileInfo, { preview: false, focusEditor: false })
  const runtimeEnvironmentId = useAppStore
    .getState()
    .openFiles.find((open) => open.id === fileId)?.runtimeEnvironmentId
  // Why: our own create's watcher echo would otherwise flag the dirty tab as changed on disk.
  recordSelfWrite(fileInfo.filePath, '', runtimeEnvironmentId, SELF_WRITE_REMOTE_TTL_MS)
  // Why: this create made the file empty; without that baseline every save is refused as stale.
  store.setLastKnownDiskSignature(fileId, getDiskBaselineSignature(''))
  store.setEditorDraft(fileId, content)
  store.markFileDirty(fileId, true)
}

async function moveStrandedDrafts(): Promise<void> {
  const state = useAppStore.getState()
  if (moving) {
    rerunRequested = true
    return
  }
  if (!state.activeWorktreeId) {
    return
  }
  moving = true
  rerunRequested = false
  try {
    const recovered = new Set<PersistedOpenFile>()
    for (const drafts of Object.values(state.strandedEditorDrafts)) {
      for (const draft of drafts) {
        if (draft.dirtyDraftContent === undefined) {
          continue
        }
        try {
          await reopenAsDirtyDraft(draft.filePath, draft.dirtyDraftContent)
          recovered.add(draft)
        } catch (error) {
          console.warn('[editor] could not recover a stranded unsaved draft', {
            filePath: draft.filePath,
            error
          })
        }
      }
    }
    // Why only after the tab holds it: the live draft now persists, so the stranded copy may go.
    useAppStore.getState().settleRecoveredStrandedEditorDrafts(recovered)
  } finally {
    moving = false
  }
  const after = useAppStore.getState()
  if (Object.keys(after.strandedEditorDrafts).length === 0) {
    unsubscribe?.()
    unsubscribe = null
  } else if (rerunRequested) {
    // A switch or connection change during the move was dropped by the in-flight guard.
    void moveStrandedDrafts()
  }
}
