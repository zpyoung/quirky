import type { Editor } from '@tiptap/react'

/**
 * Auto-focuses the rich markdown editor on mount so users can start typing
 * immediately (matching MonacoEditor's behavior). Guards against focus theft
 * from modals/dialogs and skips scrollIntoView to avoid racing with
 * useRestoreScrollPosition.
 *
 * `force` marks an explicit user handoff (Explorer open): it bypasses the theft
 * guard and claims DOM focus in this tick, because `commands.focus()` defers the
 * real `view.focus()` by a further frame. `shouldFocus` lets the caller retire a
 * handoff that expired while the frame was pending.
 */
export function autoFocusRichEditor(
  nextEditor: Editor,
  rootEl: HTMLElement | null,
  {
    force = false,
    shouldFocus = () => true,
    position = 'start'
  }: { force?: boolean; shouldFocus?: () => boolean; position?: number | 'start' } = {}
): () => void {
  // Why: Tiptap can recreate the instance before its deferred focus lands, losing explicit handoffs.
  if (force && !nextEditor.isDestroyed && shouldFocus()) {
    nextEditor.view?.dom?.focus?.({ preventScroll: true })
  }
  const scheduled = nextEditor.state
  let frameId: number | null = requestAnimationFrame(() => {
    frameId = null
    if (nextEditor.isDestroyed || !shouldFocus()) {
      return
    }
    // Why: a late frame (hidden windows paint at 1Hz) must not move a caret the user already placed or typed at.
    const { doc, selection } = nextEditor.state
    if (nextEditor.isFocused && (doc !== scheduled.doc || !selection.eq(scheduled.selection))) {
      return
    }
    const active = document.activeElement
    // Why: explicit file-open requests may hand focus to the editor; ordinary
    // lazy mounts must still leave unrelated fields and dialogs alone.
    const canTakeFocus =
      force || active === null || active === document.body || (rootEl?.contains(active) ?? false)
    if (!canTakeFocus) {
      return
    }
    // Why: pass 'start' (not null) to resolve to a proper TextSelection at
    // doc position 1. With null, Tiptap keeps whatever the editor's current
    // selection happens to be on mount — for a freshly-created empty doc
    // that's an AllSelection, which renders as a visible 0-width highlight
    // inside the placeholder instead of a normal blinking caret.
    //
    // Why: `scrollIntoView: false` prevents Tiptap's focus command from
    // scrolling the cursor into view, which would otherwise race with
    // useRestoreScrollPosition's RAF retry loop and clobber the cached
    // scroll position on every tab switch.
    nextEditor.commands.focus(position, { scrollIntoView: false })
  })
  return () => {
    if (frameId !== null) {
      cancelAnimationFrame(frameId)
      frameId = null
    }
  }
}
