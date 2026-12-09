import type { editor } from 'monaco-editor'

export type MonacoContentSyncMode = 'undoable' | 'read-only-live-tail'
/** Mount-only: a stale retained model's undo entries describe text that no longer exists. */
type MonacoMountSyncMode = MonacoContentSyncMode | 'reset-history'

export function normalizeToModelEol(
  content: string,
  model: editor.ITextModel,
  currentContent: string
): string {
  const eol = model.getEOL()
  // Why: Monaco normalizes model line endings, while filesystem content keeps
  // its raw EOLs. Compare the representation Monaco can actually retain.
  if ((eol === '\n' && !content.includes('\r')) || content === currentContent) {
    return content
  }
  const separators = eol === '\r\n' ? /\r(?!\n)|(?<!\r)\n/g : /\r\n|\r|\n/g
  return content.replace(separators, eol)
}

/** A model without line breaks takes the ending of incoming text that has them, as a fresh load would. */
function adoptIncomingLineEnding(model: editor.ITextModel, content: string): void {
  const firstBreak = content.search(/\r\n|\n|\r/)
  if (firstBreak === -1 || model.getLineCount() > 1) {
    return
  }
  const eol = content.startsWith('\r\n', firstBreak) ? '\r\n' : '\n'
  if (model.getEOL() !== eol) {
    // Literal EndOfLineSequence values (LF = 0, CRLF = 1) keep this free of the Monaco runtime.
    model.setEOL(eol === '\r\n' ? 1 : 0)
  }
}

function applyModelEdit(
  editorInstance: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  edit: editor.IIdentifiedSingleEditOperation,
  mode: MonacoContentSyncMode,
  withUndoStops: boolean
): void {
  if (mode === 'read-only-live-tail') {
    // Why: live-tail updates are machine-owned and cannot be undone by users;
    // recording them would retain the growing log again in Monaco's undo service.
    model.applyEdits([edit])
    return
  }
  if (withUndoStops) {
    editorInstance.pushUndoStop()
  }
  model.pushEditOperations([], [edit], () => null)
  if (withUndoStops) {
    editorInstance.pushUndoStop()
  }
}

function replaceModelContent(
  editorInstance: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  currentContent: string,
  content: string,
  mode: MonacoMountSyncMode,
  withUndoStops: boolean
): void {
  if (currentContent === content) {
    return
  }
  if (mode === 'reset-history') {
    // setValue drops undo entries that describe replaced text, but re-detects the EOL from it.
    const eol = model.getEndOfLineSequence()
    model.setValue(content)
    model.setEOL(eol)
    return
  }
  const fullRange = model.getFullModelRange()
  const viewState = mode === 'undoable' ? editorInstance.saveViewState() : null
  applyModelEdit(editorInstance, model, { range: fullRange, text: content }, mode, withUndoStops)
  if (viewState) {
    editorInstance.restoreViewState(viewState)
  }
}

/**
 * Reconcile a freshly-mounted editor's retained model against the current
 * `content`. Used from handleMount.
 *
 * Why: `keepCurrentModel` retains Monaco models across unmounts so undo/redo
 * survives tab switches. But @monaco-editor/react skips its value→model sync
 * on the first render after a remount and reuses the retained model — so
 * external changes that arrived while the tab was unmounted are invisible
 * until we explicitly push them into the model here.
 */
export function syncContentOnMount(
  editorInstance: editor.IStandaloneCodeEditor,
  content: string,
  mode: MonacoMountSyncMode = 'undoable'
): boolean {
  const model = editorInstance.getModel()
  if (!model) {
    return false
  }
  const currentContent = model.getValue()
  adoptIncomingLineEnding(model, content)
  const normalizedContent = normalizeToModelEol(content, model, currentContent)
  if (currentContent === normalizedContent) {
    return false
  }
  // Why: no undo stop on mount — the retained model's text was already the
  // user's last-known state, and adding an undo entry here would make Cmd+Z
  // revert to the pre-remount text, which is confusing.
  replaceModelContent(editorInstance, model, currentContent, normalizedContent, mode, false)
  return true
}

/**
 * Push a prop-driven content change into the live model. Used from a
 * useEffect that runs whenever `content` changes.
 *
 * Why: handles the live-mount update path — external file changes that
 * arrive while the editor stays mounted. The emitted-content short-circuit
 * is done at the call site before invoking this.
 */
export function syncContentUpdate(
  editorInstance: editor.IStandaloneCodeEditor,
  content: string,
  mode: MonacoContentSyncMode = 'undoable'
): void {
  const model = editorInstance.getModel()
  if (!model) {
    return
  }
  const currentContent = model.getValue()
  adoptIncomingLineEnding(model, content)
  const normalizedContent = normalizeToModelEol(content, model, currentContent)
  if (currentContent.length === normalizedContent.length) {
    replaceModelContent(editorInstance, model, currentContent, normalizedContent, mode, true)
    return
  }
  if (
    normalizedContent.length > currentContent.length &&
    normalizedContent.startsWith(currentContent)
  ) {
    // Why: preserving the existing prefix lets Monaco retain viewport,
    // selection, find-widget, and tokenization state above a live-file append.
    const fullRange = model.getFullModelRange()
    applyModelEdit(
      editorInstance,
      model,
      {
        range: {
          startLineNumber: fullRange.endLineNumber,
          startColumn: fullRange.endColumn,
          endLineNumber: fullRange.endLineNumber,
          endColumn: fullRange.endColumn
        },
        text: normalizedContent.slice(currentContent.length)
      },
      mode,
      true
    )
    return
  }
  replaceModelContent(editorInstance, model, currentContent, normalizedContent, mode, true)
}
