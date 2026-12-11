import type { AppState } from '../../../types'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds
} from '../../editor/buffers/editor-buffer-views'
import type { EditorBufferKeepRequest } from '../../editor/buffers/editor-buffer-kept'
import { editorModelRegistry } from '@/lib/editor-model-registry'
import { canAutoSaveOpenFile } from '@/components/editor/editor-autosave'
import { flushPendingEditorBuffer } from '@/components/editor/editor-pending-flush'
import { editorTabModelUri, isCodeViewTab } from '@/components/editor/editor-save-disk-precondition'
import { editorBufferOf } from '../../editor/buffers/editor-buffer-record'
import type { PdfFormDraft } from '@/components/editor/pdf-form-state'

export type RemovedEditorDraft = { filePath: string } & (
  | { dirtyDraftContent: string }
  | { pdfForm: PdfFormDraft }
)

type ReleaseNotice = AppState['releaseKeptEditorBuffers']
type RemovalNotice = { id: number; drafts: Map<string, RemovedEditorDraft> }
const pendingNotices = new Map<ReleaseNotice, RemovalNotice>()
let nextNotice = 0

/** Run before the closing store write: a rich editor or cell can still hold unflushed typing. */
export function flushRemovedEditorViews(state: AppState, removedFileIds: Iterable<string>): void {
  const flushed = new Set<string>()
  for (const viewId of removedFileIds) {
    const recordId = editorBufferIdOfView(state, viewId)
    if (!flushed.has(recordId)) {
      flushed.add(recordId)
      flushPendingEditorBuffer(state, viewId)
    }
  }
}

/** Preserve edits only when every view of their record is closing. */
export function noticeRemovedUnsavedFiles(
  state: AppState,
  removedFileIds: ReadonlySet<string>
): EditorBufferKeepRequest | undefined {
  if (removedFileIds.size === 0) {
    return undefined
  }
  const release = state.releaseKeptEditorBuffers
  let notice = pendingNotices.get(release)
  const keptViews = new Set<string>()
  for (const file of state.openFiles) {
    if (!removedFileIds.has(file.id) || !file.isDirty || !canAutoSaveOpenFile(file)) {
      continue
    }
    const siblings = editorBufferSiblingViewIds(state, file.id)
    if (keptViews.has(file.id) || !siblings.every((viewId) => removedFileIds.has(viewId))) {
      continue
    }
    const pdfForm = editorBufferOf(state, file).pdfForm
    let draft: RemovedEditorDraft
    if (pdfForm?.fields) {
      draft = { filePath: file.filePath, pdfForm }
    } else {
      const registry = isCodeViewTab(state, file) ? editorModelRegistry.get() : null
      const model = registry?.editor.getModel(registry.Uri.parse(editorTabModelUri(state, file)))
      const content = model?.isAttachedToEditor()
        ? model.getValue()
        : (state.editorDrafts[file.id] ?? model?.getValue())
      if (content === undefined) {
        continue
      }
      draft = { filePath: file.filePath, dirtyDraftContent: content }
    }
    if (!notice) {
      const batch: RemovalNotice = { id: ++nextNotice, drafts: new Map() }
      notice = batch
      pendingNotices.set(release, batch)
      queueMicrotask(() => {
        pendingNotices.delete(release)
        // Why: the same path may be reused before the user sees the notice.
        void import('@/components/editor/closed-unsaved-files-toast').then((module) =>
          module.showClosedUnsavedFilesToast([...batch.drafts.values()], () => release(batch.id))
        )
      })
    }
    notice.drafts.set(file.id, draft)
    for (const viewId of siblings) {
      keptViews.add(viewId)
    }
  }
  return notice && keptViews.size > 0 ? { notice: notice.id, viewIds: keptViews } : undefined
}
