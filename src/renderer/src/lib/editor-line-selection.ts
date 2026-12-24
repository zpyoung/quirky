import type { editor } from 'monaco-editor'

type SelectableEditor = Pick<
  editor.IStandaloneCodeEditor,
  'getSelection' | 'onDidChangeCursorSelection' | 'onDidDispose'
>
type SelectedEditor = { instance: SelectableEditor; fileIdRef: { readonly current: string } }

let latest: SelectedEditor | null = null

/** Remembers the editor the user last selected in, because running a command takes its focus. */
export function trackEditorSelection(
  instance: SelectableEditor,
  fileIdRef: SelectedEditor['fileIdRef']
): void {
  instance.onDidChangeCursorSelection(() => {
    latest = { instance, fileIdRef }
  })
  instance.onDidDispose(() => {
    if (latest?.instance === instance) {
      latest = null
    }
  })
}

/** The whole lines selected in a file, or undefined when only the cursor is there. */
export function selectedEditorLines(fileId: string): { start: number; end: number } | undefined {
  const selection =
    latest?.fileIdRef.current === fileId ? latest.instance.getSelection() : undefined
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
