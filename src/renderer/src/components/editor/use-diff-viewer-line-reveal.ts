import { useEffect } from 'react'
import type { RefObject } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'

type LineChange = Pick<
  editor.ILineChange,
  | 'originalStartLineNumber'
  | 'originalEndLineNumber'
  | 'modifiedStartLineNumber'
  | 'modifiedEndLineNumber'
>

/** Where a line of the original text is, or was removed, in the modified one. */
export function modifiedLineOf(originalLine: number, changes: readonly LineChange[]): number {
  let shift = 0
  for (const change of changes) {
    const { originalStartLineNumber: start, originalEndLineNumber: end } = change
    // An end of 0 means that this side has none of the lines, and the start is the line before them.
    const added = end === 0
    if (originalLine < start || (added && originalLine === start)) {
      break
    }
    if (!added && originalLine <= end) {
      return Math.max(1, change.modifiedStartLineNumber)
    }
    const modifiedEnd = change.modifiedEndLineNumber || change.modifiedStartLineNumber
    shift = modifiedEnd - (added ? start : end)
  }
  return Math.max(1, originalLine + shift)
}

/** The line this diff was opened at, until the viewer has shown it. */
export function usePendingDiffReveal(fileId: string | undefined): PendingEditorReveal | null {
  return useAppStore(({ pendingEditorReveal: reveal }) =>
    reveal?.diffSide && reveal.fileId === fileId ? reveal : null
  )
}

export function useDiffViewerLineReveal(
  diffEditorRef: RefObject<editor.IStandaloneDiffEditor | null>,
  modifiedEditor: editor.ICodeEditor | null,
  reveal: PendingEditorReveal | null
): void {
  useEffect(() => {
    const diffEditor = diffEditorRef.current
    if (!reveal || !diffEditor || !modifiedEditor) {
      return
    }
    let frame = 0
    const show = (): void => {
      const changes = diffEditor.getLineChanges()
      const original = diffEditor.getOriginalEditor()
      if (!changes || !original.getModel() || !modifiedEditor.getModel()) {
        return
      }
      const { line, diffSide } = reveal
      const onOriginal = diffSide === 'original'
      const modifiedLine = onOriginal ? modifiedLineOf(line, changes) : line
      // First here, since Monaco unfolds other lines for a cursor in the original text.
      modifiedEditor.setPosition({ lineNumber: modifiedLine, column: 1 })
      if (onOriginal) {
        original.setPosition({ lineNumber: line, column: 1 })
      }
      // Both sides scroll together, and an inline diff only shows the modified one.
      modifiedEditor.revealLineInCenter(modifiedLine)
      if (useAppStore.getState().pendingEditorReveal === reveal) {
        useAppStore.getState().setPendingEditorReveal(null)
      }
    }
    const schedule = (): void => {
      cancelAnimationFrame(frame)
      // Two frames, because the cached view of a reopened diff is restored in the first.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(show)
      })
    }
    schedule()
    const updates = diffEditor.onDidUpdateDiff(schedule)
    return () => {
      updates.dispose()
      cancelAnimationFrame(frame)
    }
  }, [diffEditorRef, modifiedEditor, reveal])
}
