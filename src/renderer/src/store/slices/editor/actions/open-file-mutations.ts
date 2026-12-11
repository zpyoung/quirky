import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import { isEditorTabContentType } from '../tabs/editor-tab-content-type'
import type { Tab } from '../../../../../../shared/tab-types'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/layout-owner-switch'
import { withPreviewEnded } from '../../tabs/tab-preview-flag'
import {
  previewEditorTabsOf,
  recordPromotedEditorTabsInLayoutOwner
} from '../tabs/editor-tab-layout-owner'
import {
  editorBufferOf,
  updateEditorBuffer,
  writeEditorBuffer
} from '../buffers/editor-buffer-record'
import { getDiskBaselineSignature } from '../../../../../../shared/disk-baseline-signature'
import { editorBufferIdOfView, editorBufferSiblingViewIds } from '../buffers/editor-buffer-views'

function withoutKeys<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  const next = { ...record }
  for (const key of keys) {
    delete next[key]
  }
  return next
}

export function createOpenFileMutations(
  set: EditorSet,
  get: EditorGet
): Pick<
  EditorSlice,
  | 'setActiveFile'
  | 'markFileDirty'
  | 'setPdfFormDraft'
  | 'setExternalMutation'
  | 'setLastKnownDiskSignature'
  | 'setTerminalArtifactGrant'
  | 'clearSelfMoveEcho'
  | 'clearUntitled'
> {
  return {
    setActiveFile: (fileId, targetWorktreeId) => {
      const file = get().openFiles.find(
        (entry) =>
          entry.id === fileId &&
          (targetWorktreeId === undefined || entry.worktreeId === targetWorktreeId)
      )
      if (!file) {
        return
      }
      set((s) => {
        const worktreeId = file.worktreeId
        // Why the scope guard: an overlay workspace (the floating panel) activates files while a
        // different workspace owns global selection; moving activeFileId would break the
        // agent-auto-ack invariant that the floating active tab never becomes global selection.
        const scopeWorktreeId = targetWorktreeId ?? worktreeId ?? s.activeWorktreeId
        return {
          ...(scopeWorktreeId === s.activeWorktreeId ? { activeFileId: fileId } : {}),
          activeFileIdByWorktree: worktreeId
            ? { ...s.activeFileIdByWorktree, [worktreeId]: fileId }
            : s.activeFileIdByWorktree
        }
      })
      const state = get()
      const worktreeId = targetWorktreeId ?? file.worktreeId ?? state.activeWorktreeId
      if (!worktreeId) {
        return
      }
      const groupId =
        state.activeGroupIdByWorktree?.[worktreeId] ?? state.groupsByWorktree?.[worktreeId]?.[0]?.id
      if (!groupId) {
        return
      }
      const item =
        state.findTabForEntityInGroup?.(worktreeId, groupId, fileId, 'editor') ??
        state.findTabForEntityInGroup?.(worktreeId, groupId, fileId, 'diff') ??
        state.findTabForEntityInGroup?.(worktreeId, groupId, fileId, 'conflict-review')
      if (item) {
        state.activateTab?.(item.id, { worktreeId })
      }
    },

    markFileDirty: (fileId, dirty, opts) => {
      const promoted: Tab[] = []
      set((s) => {
        // Why: this fires on every keystroke; rebuilding openFiles unconditionally thrashes subscribers and caused typing lag, so bail when nothing changes.
        const file = s.openFiles.find((f) => f.id === fileId)
        if (!file) {
          return s
        }
        // Why: read-only tabs can never become dirty; hard no-op any stray change/save callback that reached here.
        if (
          (file.readOnly === true || file.csvPreviewOnly === true) &&
          (dirty || opts?.written !== true)
        ) {
          return s
        }
        const buffer = editorBufferOf(s, file)
        const needsPreviewClear = dirty && file.isPreview
        // Why: a clean tab holds no draft of the disk text; a kept one could later restore stale
        // text into a shared model. A draft that differs from disk (whitespace a Markdown view
        // does not count as an edit) is a real unsaved edit and stays.
        const draft = s.editorDrafts[fileId]
        const dropDraft =
          !dirty &&
          draft !== undefined &&
          (buffer.lastKnownDiskSignature === undefined ||
            getDiskBaselineSignature(draft) === buffer.lastKnownDiskSignature)
        const dropPdfForm = !dirty && opts?.written !== true && buffer.pdfForm?.fields != null
        if (
          buffer.isDirty === dirty &&
          file.isDirty === dirty &&
          !needsPreviewClear &&
          !dropDraft &&
          !dropPdfForm
        ) {
          return s
        }
        if (QUIRKY_LAYOUT_OWNER_IS_MAIN && needsPreviewClear) {
          promoted.push(...previewEditorTabsOf(s.unifiedTabsByWorktree, fileId))
        }
        return {
          ...writeEditorBuffer(
            s,
            fileId,
            { isDirty: dirty, ...(dropPdfForm ? { pdfForm: undefined } : {}) },
            needsPreviewClear ? { isPreview: undefined } : undefined
          ),
          // Why every view: views of one record share one draft.
          ...(dropDraft
            ? { editorDrafts: withoutKeys(s.editorDrafts, editorBufferSiblingViewIds(s, fileId)) }
            : {}),
          ...(needsPreviewClear
            ? {
                unifiedTabsByWorktree: Object.fromEntries(
                  Object.entries(s.unifiedTabsByWorktree ?? {}).map(([worktreeId, tabs]) => [
                    worktreeId,
                    tabs.map((tab) =>
                      tab.entityId === fileId && isEditorTabContentType(tab.contentType)
                        ? withPreviewEnded(tab)
                        : tab
                    )
                  ])
                )
              }
            : {})
        }
      })
      // Switch point: main records that an edit made a preview tab permanent.
      if (QUIRKY_LAYOUT_OWNER_IS_MAIN && promoted.length > 0) {
        recordPromotedEditorTabsInLayoutOwner(get(), promoted)
      }
    },

    setPdfFormDraft: (fileId, pdfForm) =>
      set((s) => {
        const recordId = editorBufferIdOfView(s, fileId)
        const record = s.editorBuffers[recordId]
        if (!record || record.pdfForm === pdfForm) {
          return s
        }
        return { editorBuffers: { ...s.editorBuffers, [recordId]: { ...record, pdfForm } } }
      }),

    setExternalMutation: (fileId, mutation) =>
      set((s) => updateEditorBuffer(s, fileId, { externalMutation: mutation ?? undefined })),

    setLastKnownDiskSignature: (fileId, signature) =>
      set((s) => updateEditorBuffer(s, fileId, { lastKnownDiskSignature: signature })),

    // Why: never touches readOnly, which also guards transcripts and keeps dirty drafts out of sessions.
    setTerminalArtifactGrant: (fileId, grantId) =>
      set((s) => ({
        openFiles: s.openFiles.map((f) =>
          f.id === fileId && f.terminalArtifactGrantId !== grantId
            ? { ...f, terminalArtifactGrantId: grantId }
            : f
        )
      })),

    clearSelfMoveEcho: (fileId) =>
      set((s) => {
        const file = s.openFiles.find((f) => f.id === fileId)
        if (!file?.pendingSelfMoveEcho) {
          return s
        }
        return {
          openFiles: s.openFiles.map((f) =>
            f.id === fileId ? { ...f, pendingSelfMoveEcho: undefined } : f
          )
        }
      }),
    clearUntitled: (fileId) =>
      set((s) => ({
        openFiles: s.openFiles.map((f) => (f.id === fileId ? { ...f, isUntitled: undefined } : f))
      }))
  }
}
