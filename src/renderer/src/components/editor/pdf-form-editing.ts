import type * as pdfjsLib from 'pdfjs-dist'
import { useAppStore } from '@/store'
import { editorBufferOf } from '@/store/slices/editor/buffers/editor-buffer-record'
import { getEditorFileOperationContext } from '@/lib/editor-file-operation-owner'
import { getRelativePathInsideWorktree } from '@/runtime/runtime-file-routing'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import {
  STAGED_BINARY_FILE_SAVE_RUNTIME_CAPABILITY,
  STAGED_FILE_SAVE_LIMITS
} from '../../../../shared/staged-file-save'
import { pdfBytesSha256 } from './pdf-form-save'
import type { PdfFormBaseline, PdfFormDraft } from './pdf-form-state'
import type { PdfDocumentSource } from './pdf-document-loader'

const activeWriters = new Set<symbol>()

export function currentPdfFormDraft(fileId: string): PdfFormDraft | undefined {
  const state = useAppStore.getState()
  const file = state.openFiles.find((candidate) => candidate.id === fileId)
  return file ? editorBufferOf(state, file).pdfForm : undefined
}

export function retainedPdfFormSource(
  fileId: string | null,
  diskSource: PdfDocumentSource
): PdfDocumentSource {
  const draft = fileId ? currentPdfFormDraft(fileId) : undefined
  return draft?.fields ? { bytes: draft.baseline.bytes } : diskSource
}

export async function preparePdfForm(
  doc: pdfjsLib.PDFDocumentProxy,
  fileId: string
): Promise<PdfFormBaseline | null> {
  const state = useAppStore.getState()
  const file = state.openFiles.find((candidate) => candidate.id === fileId)
  if (
    !file ||
    file.mode !== 'edit' ||
    file.readOnly ||
    file.terminalArtifactGrantId ||
    file.mirroredFromRuntimeSession ||
    !globalThis.crypto?.subtle
  ) {
    return null
  }
  try {
    const worktree = state.getKnownWorktreeById(
      file.worktreeId,
      file.operationProvenance?.generation.route.executionHostId ?? undefined
    )
    const context = getEditorFileOperationContext(state, file, worktree?.path ?? null)
    if (
      !worktree ||
      context.connectionId ||
      !getRelativePathInsideWorktree(context.worktreePath, file.filePath)
    ) {
      return null
    }
    if (!(await doc.getFieldObjects())) {
      return null
    }
    if (
      context.target.kind === 'environment' &&
      !(await runtimeEnvironmentSupportsCapability(
        context.target.environmentId,
        STAGED_BINARY_FILE_SAVE_RUNTIME_CAPABILITY
      ))
    ) {
      return null
    }
    const draft = currentPdfFormDraft(fileId)
    if (draft?.fields) {
      for (const [field, value] of draft.fields) {
        doc.annotationStorage.setValue(field, structuredClone(value))
      }
      return draft.baseline
    }
    // Editable viewers load the complete baseline before exposing fields. Later reads or saves can
    // use these bytes after the display task fails or is replaced.
    const bytes = await doc.getData()
    if (bytes.byteLength > STAGED_FILE_SAVE_LIMITS.maxBytesPerSave) {
      return null
    }
    return { bytes, sha256: await pdfBytesSha256(bytes) }
  } catch {
    // The document can still be previewed even if its host cannot safely save forms.
    return null
  }
}

export function attachPdfFormEditing(
  doc: pdfjsLib.PDFDocumentProxy,
  root: HTMLElement,
  fileId: string,
  baseline: PdfFormBaseline,
  writer: symbol
): (() => void) | null {
  const initial = currentPdfFormDraft(fileId)
  if (initial?.writer && initial.writer !== writer && activeWriters.has(initial.writer)) {
    return null
  }
  activeWriters.add(writer)
  useAppStore.getState().setPdfFormDraft(fileId, {
    baseline,
    fields: initial?.fields ?? null,
    writer
  })
  let detached = false
  const storage = doc.annotationStorage
  const trackInput = (event: Event): void => {
    if (!(event.target instanceof Element) || !event.target.closest('.annotationLayer')) {
      return
    }
    const before = storage.serializable.hash
    queueMicrotask(() => {
      const draft = currentPdfFormDraft(fileId)
      if (detached || draft?.writer !== writer) {
        return
      }
      const { hash, map } = storage.serializable
      if (hash === before) {
        return
      }
      const fields = new Map<string, object>()
      for (const [id, value] of map ?? []) {
        if (typeof id === 'string' && value && typeof value === 'object') {
          fields.set(id, structuredClone(value))
        }
      }
      const state = useAppStore.getState()
      state.setPdfFormDraft(fileId, { ...draft, fields })
      state.markFileDirty(fileId, true)
    })
  }
  const formEvents = ['input', 'change', 'click'] as const
  for (const type of formEvents) {
    root.addEventListener(type, trackInput, true)
  }
  return () => {
    detached = true
    activeWriters.delete(writer)
    for (const type of formEvents) {
      root.removeEventListener(type, trackInput, true)
    }
    const current = currentPdfFormDraft(fileId)
    if (current?.writer === writer) {
      useAppStore
        .getState()
        .setPdfFormDraft(fileId, current.fields ? { ...current, writer: null } : undefined)
    }
  }
}
