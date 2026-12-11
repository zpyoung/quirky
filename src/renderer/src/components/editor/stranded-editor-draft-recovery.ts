import { useAppStore } from '@/store'
import type { PersistedOpenFile } from '../../../../shared/workspace-session-state-types'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance,
  getEditorFileOperationContext
} from '@/lib/editor-file-operation-owner'
import {
  createUntitledMarkdownFile,
  type UntitledMarkdownFileInfo
} from '@/lib/create-untitled-markdown'
import { recordSelfWrite, SELF_WRITE_REMOTE_TTL_MS } from './editor-self-write-registry'
import { buildWorkspaceSessionPayload } from '@/lib/workspace-session'
import { persistWorkspaceSessionByHost } from '@/lib/workspace-session-host-persistence'
import type { RemovedEditorDraft } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'

import type { AppState } from '@/store/types'
import { writeRuntimeBinaryFileStaged } from '@/runtime/runtime-staged-file-save'

let moving = false
let rerunRequested = false
let unsubscribe: (() => void) | null = null
// A retry reopens the file it already created instead of making a second untitled file.
const createdForDraft = new WeakMap<Pick<PersistedOpenFile, 'filePath'>, UntitledMarkdownFileInfo>()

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

async function reopenAsDirtyDraft(
  draft: Pick<PersistedOpenFile, 'filePath'>,
  content: string,
  destination: AppState,
  focusEditor = false
): Promise<void> {
  const created = createdForDraft.get(draft)
  if (
    created &&
    useAppStore.getState().openFiles.some((open) => open.filePath === created.filePath)
  ) {
    return
  }
  const fileInfo = created ?? (await createRecoveryFile(draft.filePath, destination))
  createdForDraft.set(draft, fileInfo)
  const store = useAppStore.getState()
  const fileId = store.openFile(fileInfo, { preview: false, focusEditor })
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

async function createRecoveryFile(
  filePath: string,
  state: AppState
): Promise<UntitledMarkdownFileInfo> {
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
  return createUntitledMarkdownFile(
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
}

export async function reopenAsRecoveredPdf(
  draft: Extract<RemovedEditorDraft, { pdfForm: unknown }>,
  destination: AppState = useAppStore.getState()
): Promise<void> {
  // Why lazy: startup recovery usually only handles text.
  const { serializePdfForm, pdfBytesSha256 } = await import('./pdf-form-save')
  const bytes = await serializePdfForm(draft.pdfForm)
  const emptySha256 = await pdfBytesSha256(new Uint8Array(0))
  const file = createdForDraft.get(draft) ?? (await createRecoveryFile(draft.filePath, destination))
  createdForDraft.set(draft, file)
  const provenance = file.operationProvenance
  const worktree = destination.getKnownWorktreeById(
    file.worktreeId,
    provenance?.generation.route.executionHostId ?? undefined
  )
  if (!worktree || !provenance) {
    throw new Error('Could not verify the workspace for PDF recovery.')
  }
  const context = getEditorFileOperationContext(destination, file, worktree.path)
  const result = await writeRuntimeBinaryFileStaged(
    context,
    file.filePath,
    bytes,
    emptySha256,
    () => assertEditorFileOperationCurrent(useAppStore.getState(), file.worktreeId, provenance)
  )
  if (!result.ok) {
    throw new Error('The recovery file changed before the PDF could be written.')
  }
  useAppStore
    .getState()
    .openFile({ ...file, isUntitled: false }, { preview: false, focusEditor: true })
  createdForDraft.delete(draft)
}

/** Reopen as new dirty files in the workspace selected when the user clicked Reopen. */
export async function reopenRemovedEditorDrafts(
  drafts: readonly RemovedEditorDraft[]
): Promise<RemovedEditorDraft[]> {
  const destination = useAppStore.getState()
  const failed: RemovedEditorDraft[] = []
  for (const draft of drafts) {
    try {
      await ('pdfForm' in draft
        ? reopenAsRecoveredPdf(draft, destination)
        : reopenAsDirtyDraft(draft, draft.dirtyDraftContent, destination, true))
    } catch {
      failed.push(draft)
    }
  }
  return failed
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
          await reopenAsDirtyDraft(draft, draft.dirtyDraftContent, useAppStore.getState())
          recovered.add(draft)
        } catch (error) {
          console.warn('[editor] could not recover a stranded unsaved draft', {
            filePath: draft.filePath,
            error
          })
        }
      }
    }
    if (recovered.size > 0) {
      // Why durable first: until a snapshot holds the recovered tab, the stranded copy is the only one on disk.
      const latest = useAppStore.getState()
      await persistWorkspaceSessionByHost(
        window.api.session,
        buildWorkspaceSessionPayload(latest),
        latest
      ).then(
        () => useAppStore.getState().settleRecoveredStrandedEditorDrafts(recovered),
        (error: unknown) =>
          console.warn('[editor] could not persist recovered drafts; they stay stranded', error)
      )
    }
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
