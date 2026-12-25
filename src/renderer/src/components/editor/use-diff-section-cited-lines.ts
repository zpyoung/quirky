import { useEffect, type RefObject } from 'react'
import type { editor } from 'monaco-editor'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import { hasLayoutBox } from '@/hooks/virtualized-hidden-row-measurement'
import type { BehaviorPassage } from '../../../../shared/behavior-review/behavior-review'
import { COMBINED_DIFF_VIEWPORT_SELECTOR } from './combined-diff-viewport'
import { diffEditorIsSideBySide } from './diff-editor-word-wrap-options'
import type { DiffSection } from './diff-section-types'
import { modifiedLineOf } from './use-diff-viewer-line-reveal'

/** Frames in which unfolding lines can still move them. */
const SETTLING_FRAMES = 12

/** Passages the reader was already taken to, so a row that comes back on screen stays put. */
const visited = new WeakSet<CitedPassages>()

function paneOf(diffEditor: editor.IStandaloneDiffEditor, { side }: BehaviorPassage) {
  return side === 'before' ? diffEditor.getOriginalEditor() : diffEditor.getModifiedEditor()
}

/**
 * Unfolds lines without a trace: only a moved cursor makes Monaco show unchanged code. It moves in
 * the new text for old lines too, since Monaco unfolds other lines for a cursor in the old one.
 */
function unfold(
  diffEditor: editor.IStandaloneDiffEditor,
  { side, line, endLine }: BehaviorPassage
): void {
  const modified = diffEditor.getModifiedEditor()
  const selections = modified.getSelections()
  const changes = diffEditor.getLineChanges() ?? []
  const last = modified.getModel()?.getLineCount() ?? line
  for (const cited of [line, endLine]) {
    const lineNumber = side === 'before' ? modifiedLineOf(cited, changes) : cited
    modified.setPosition({ lineNumber: Math.min(lineNumber, last), column: 1 })
  }
  if (selections) {
    modified.setSelections(selections)
  }
}

function centerInViewport(
  diffEditor: editor.IStandaloneDiffEditor,
  passage: BehaviorPassage
): void {
  const modified = diffEditor.getModifiedEditor()
  // An inline diff has the old lines between the new ones.
  const ownPane = passage.side === 'after' || diffEditorIsSideBySide(diffEditor)
  const pane = ownPane ? paneOf(diffEditor, passage) : modified
  const line = ownPane
    ? passage.line
    : modifiedLineOf(passage.line, diffEditor.getLineChanges() ?? [])
  const node = pane.getContainerDomNode()
  const viewport = node.closest<HTMLElement>(COMBINED_DIFF_VIEWPORT_SELECTOR)
  if (!viewport || !hasLayoutBox(node)) {
    return
  }
  const top =
    node.getBoundingClientRect().top + pane.getTopForLineNumber(line) - pane.getScrollTop()
  const middle = viewport.getBoundingClientRect().top + viewport.clientHeight / 2
  // Unmarked, so the viewer keeps this place like one the reader scrolled to.
  viewport.scrollTop += Math.round(top - middle)
}

function canShowLines({
  loadOnDemand,
  loading,
  error,
  diffResult,
  largeDiffRenderLimit
}: DiffSection) {
  return (
    !loadOnDemand &&
    !error &&
    !largeDiffRenderLimit?.limited &&
    (loading || diffResult === null || diffResult.kind === 'text')
  )
}

/**
 * Brings the lines that a change cites on screen and marks them. Focus, selection, folds the reader
 * opened and comments being written stay as they are.
 */
export function useDiffSectionCitedLines({
  cited,
  section,
  diffEditorRef,
  modifiedEditor
}: {
  cited: CitedPassages | null
  section: DiffSection
  diffEditorRef: RefObject<editor.IStandaloneDiffEditor | null>
  modifiedEditor: editor.ICodeEditor | null
}): void {
  const showable = canShowLines(section)
  useEffect(() => {
    if (cited && !showable) {
      cited.onMissing()
    }
  }, [cited, showable])
  useEffect(() => {
    const diffEditor = diffEditorRef.current
    if (!cited || !showable || !diffEditor || !modifiedEditor) {
      return
    }
    let frame = 0
    let marks: editor.IEditorDecorationsCollection[] = []
    const clearMarks = (): void => marks.forEach((mark) => mark.clear())
    const show = (): void => {
      if (!diffEditor.getLineChanges()) {
        return
      }
      const held = cited.passages.filter(
        (passage) => passage.line <= (paneOf(diffEditor, passage).getModel()?.getLineCount() ?? 0)
      )
      clearMarks()
      marks = held.map((passage) =>
        paneOf(diffEditor, passage).createDecorationsCollection([
          {
            range: {
              startLineNumber: passage.line,
              startColumn: 1,
              endLineNumber: passage.endLine,
              endColumn: 1
            },
            options: { isWholeLine: true, className: 'behavior-cited-line' }
          }
        ])
      )
      if (visited.has(cited)) {
        return
      }
      visited.add(cited)
      const [first] = held
      if (!first) {
        cited.onMissing()
        return
      }
      held.forEach((passage) => unfold(diffEditor, passage))
      let left = SETTLING_FRAMES
      const settle = (): void => {
        centerInViewport(diffEditor, first)
        left -= 1
        if (left > 0) {
          frame = requestAnimationFrame(settle)
        }
      }
      settle()
      if (first.side === 'before' && !diffEditorIsSideBySide(diffEditor)) {
        // Monaco draws old lines into an inline diff without a way to mark them.
        cited.onMissing()
      }
    }
    frame = requestAnimationFrame(show)
    const updates = diffEditor.onDidUpdateDiff(() => {
      if (!visited.has(cited)) {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(show)
      }
    })
    return () => {
      updates.dispose()
      cancelAnimationFrame(frame)
      clearMarks()
    }
  }, [cited, diffEditorRef, modifiedEditor, showable])
}
