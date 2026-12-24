import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import { getConnectionIdForFile } from '@/lib/connection-context'
import { readRuntimeFileContent } from '@/runtime/runtime-file-read-client'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import { notifyEditorFileCacheStale } from '@/components/editor/editor-autosave'
import { flushPendingEditorBuffer } from '@/components/editor/editor-pending-flush'
import {
  editorModelSiblingTabs,
  setEditorDiskBaseline
} from '@/components/editor/editor-save-disk-precondition'
import {
  recordSelfWrite,
  SELF_WRITE_REMOTE_TTL_MS
} from '@/components/editor/editor-self-write-registry'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import type { UnsavedTextUpdate } from '../../../../shared/unsaved-text/unsaved-text-protocol'

type HostWrite = { before: string; after: string; content: string }

/** What the host wrote under these tabs, or null when disk can't be shown to hold exactly that. */
async function readHostWrite(
  fileIds: readonly string[],
  { diskBefore, diskAfter }: UnsavedTextUpdate
): Promise<HostWrite | null> {
  if (!diskBefore || !diskAfter || diskBefore === diskAfter) {
    return null
  }
  const file = useAppStore
    .getState()
    .openFiles.find((tab) => fileIds.includes(tab.id) && tab.lastKnownDiskSignature === diskBefore)
  if (!file) {
    return null
  }
  try {
    const read = await readRuntimeFileContent({
      target: runtimeTargetForOwnerEnvironment(file.runtimeEnvironmentId ?? null),
      filePath: file.filePath,
      relativePath: file.relativePath,
      worktreeId: file.worktreeId,
      connectionId: getConnectionIdForFile(file.worktreeId, file.filePath) ?? undefined,
      expectedExternalSshTargetId: file.externalSshTargetId
    })
    return !read.isBinary && getDiskBaselineSignature(read.content) === diskAfter
      ? { before: diskBefore, after: diskAfter, content: read.content }
      : null
  } catch {
    // The tab keeps its old baseline, so its next save asks the user what to keep.
    return null
  }
}

/** The host's own write is not a conflict for a tab whose text now includes it. */
function adoptHostWrite(file: OpenFile, write: HostWrite): void {
  recordSelfWrite(
    file.filePath,
    write.content,
    file.runtimeEnvironmentId,
    file.runtimeEnvironmentId?.trim() ? SELF_WRITE_REMOTE_TTL_MS : undefined
  )
  setEditorDiskBaseline(useAppStore.getState(), file.id, write.after)
  for (const tab of editorModelSiblingTabs(useAppStore.getState(), file)) {
    if (tab.externalMutation === 'changed') {
      useAppStore.getState().setExternalMutation(tab.id, null)
    }
    notifyEditorFileCacheStale(tab.id, write.content)
  }
}

/** Puts the host's new text in the buffers that still hold what was sent. */
export async function applyUnsavedTextUpdate(
  fileIds: readonly string[],
  update: UnsavedTextUpdate,
  text: string
): Promise<void> {
  const write = await readHostWrite(fileIds, update)
  for (const fileId of fileIds) {
    flushPendingEditorBuffer(useAppStore.getState(), fileId)
    const state = useAppStore.getState()
    const file = state.openFiles.find((tab) => tab.id === fileId)
    const draft = state.editorDrafts[fileId]
    if (
      !file ||
      draft === undefined ||
      getDiskBaselineSignature(draft) !== update.expectedSignature
    ) {
      continue
    }
    if (write && file.lastKnownDiskSignature === write.before) {
      adoptHostWrite(file, write)
    }
    // Why the draft alone: the open editor applies it as an undoable edit that keeps its view.
    useAppStore.getState().setEditorDraft(fileId, text)
  }
}
