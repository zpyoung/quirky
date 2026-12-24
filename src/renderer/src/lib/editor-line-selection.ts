import type { editor } from 'monaco-editor'

type SelectableEditor = Pick<
  editor.IStandaloneCodeEditor,
  'getSelection' | 'onDidChangeCursorSelection' | 'onDidDispose'
>

/** Live editors, with the one selected in last at the end. A file can be open in two panes. */
const editors = new Map<SelectableEditor, { readonly current: string }>()

/** Keeps an editor's selection readable after a command takes its focus. */
export function trackEditorSelection(
  instance: SelectableEditor,
  fileIdRef: { readonly current: string }
): void {
  instance.onDidChangeCursorSelection(() => {
    editors.delete(instance)
    editors.set(instance, fileIdRef)
  })
  instance.onDidDispose(() => {
    editors.delete(instance)
  })
}

/** The whole lines selected in a file, or undefined when only the cursor is there. */
export function selectedEditorLines(fileId: string): { start: number; end: number } | undefined {
  const instance = [...editors].findLast(([, fileIdRef]) => fileIdRef.current === fileId)?.[0]
  const selection = instance?.getSelection()
  if (!selection) {
    return undefined
  }
  const { startLineNumber: start, startColumn, endLineNumber, endColumn } = selection
  if (start === endLineNumber && startColumn === endColumn) {
    return undefined
  }
  // Selecting whole lines leaves the cursor at the start of the next one.
  return {
    start,
    end: endColumn === 1 && endLineNumber > start ? endLineNumber - 1 : endLineNumber
  }
}
