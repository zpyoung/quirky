import type { EditorView } from '@tiptap/pm/view'
import { TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'

export function focusRichMarkdownEditorFromSearch(
  event: MouseEvent,
  view: Pick<EditorView, 'dom' | 'focus' | 'state'> | null
): void {
  if (
    !view ||
    event.button !== 0 ||
    (event.defaultPrevented && !(view.state.selection instanceof CellSelection))
  ) {
    return
  }

  const editorDom = view.dom
  const target = event.target
  if (!(target instanceof Element) || !editorDom.contains(target)) {
    return
  }

  const root = editorDom.closest('.rich-markdown-editor-shell')
  const activeElement = editorDom.ownerDocument.activeElement
  if (
    !root ||
    !activeElement?.closest('.rich-markdown-search') ||
    activeElement.closest('.rich-markdown-editor-shell') !== root
  ) {
    return
  }

  const control = target.closest('button, input, textarea, select, [contenteditable="false"]')
  if (control && editorDom.contains(control)) {
    return
  }

  if (event.shiftKey || event.defaultPrevented) {
    // Shift extends the current selection; handled cell selection has no browser default.
    view.focus()
  } else {
    // Native focus preserves the browser's upcoming click or drag selection.
    editorDom.focus({ preventScroll: true })
  }
}

/**
 * Brings the editor state's text selection up to date with the native one as focus moves to
 * this editor's Find widget, so a later Shift click extends from where the user left the caret.
 */
export function syncRichMarkdownSelectionOnSearchFocus(
  event: Pick<FocusEvent, 'target' | 'relatedTarget'>,
  view: Pick<EditorView, 'composing' | 'dispatch' | 'dom' | 'posAtDOM' | 'state'> | null
): void {
  if (!view || view.composing || event.target !== view.dom) {
    return
  }
  const search =
    event.relatedTarget instanceof Element
      ? event.relatedTarget.closest('.rich-markdown-search')
      : null
  const root = view.dom.closest('.rich-markdown-editor-shell')
  if (!search || !root?.contains(search) || !(view.state.selection instanceof TextSelection)) {
    return
  }

  // selectionchange arrives late and is ignored once the editor has lost focus
  const native = view.dom.ownerDocument.getSelection()
  if (
    !native?.anchorNode ||
    !native.focusNode ||
    !view.dom.contains(native.anchorNode) ||
    !view.dom.contains(native.focusNode)
  ) {
    return
  }
  const { doc } = view.state
  const selection = TextSelection.between(
    doc.resolve(view.posAtDOM(native.anchorNode, native.anchorOffset)),
    doc.resolve(view.posAtDOM(native.focusNode, native.focusOffset))
  )
  if (!selection.eq(view.state.selection)) {
    view.dispatch(view.state.tr.setSelection(selection))
  }
}
