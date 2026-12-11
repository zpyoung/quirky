import { getDocument } from 'pdfjs-dist'
import type { OpenFile } from '@/store/slices/editor'
import { editorBufferOf } from '@/store/slices/editor/buffers/editor-buffer-record'
import { writeRuntimeBinaryFileStaged } from '@/runtime/runtime-staged-file-save'
import type { RuntimeFileOperationArgs } from '@/runtime/runtime-file-client-types'
import type { AppStoreApi } from './editor-save-queue'
import type { EditorSaveResult } from './editor-save-disk-precondition'
import { buildPdfJsDocumentOptions } from './pdf-js-document-options'
import type { PdfFormDraft } from './pdf-form-state'

export async function pdfBytesSha256(bytes: Uint8Array): Promise<string> {
  const data =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : bytes.slice()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Use the original complete PDF, even if the display task has been replaced or a range failed. */
export async function serializePdfForm(draft: PdfFormDraft): Promise<Uint8Array> {
  if (!draft.fields) {
    return draft.baseline.bytes
  }
  const task = getDocument(
    buildPdfJsDocumentOptions({ data: draft.baseline.bytes.slice() }, document.baseURI)
  )
  try {
    const doc = await task.promise
    for (const [id, value] of draft.fields) {
      doc.annotationStorage.setValue(id, value)
    }
    return await doc.saveDocument()
  } finally {
    await task.destroy()
  }
}

export async function savePdfEditorForm(
  store: AppStoreApi,
  file: OpenFile,
  context: RuntimeFileOperationArgs,
  draft: PdfFormDraft,
  assertCurrent: () => void,
  getWriter: () => OpenFile | null
): Promise<EditorSaveResult> {
  const bytes = await serializePdfForm(draft)
  const sha256 = await pdfBytesSha256(bytes)
  const result = await writeRuntimeBinaryFileStaged(
    context,
    file.filePath,
    bytes,
    draft.baseline.sha256,
    assertCurrent
  )
  const writer = getWriter()
  if (writer) {
    const state = store.getState()
    const latest = editorBufferOf(state, writer).pdfForm
    if (latest?.baseline === draft.baseline) {
      if (!result.ok) {
        state.setExternalMutation(writer.id, 'changed')
      } else {
        const newerFields = latest.fields === draft.fields ? null : latest.fields
        state.setPdfFormDraft(writer.id, {
          ...latest,
          baseline: { bytes, sha256 },
          fields: newerFields
        })
        state.markFileDirty(writer.id, newerFields !== null, { written: true })
        state.setExternalMutation(writer.id, null)
      }
    }
  }
  return result.ok ? 'written' : 'blocked-stale'
}
