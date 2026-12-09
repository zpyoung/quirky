type CaretKeyEvent = {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Shift+Home/End should move a search input's caret; other modified variants stay list jumps. */
export function isCommandInputCaretKey(event: CaretKeyEvent): boolean {
  if (
    (event.key !== 'Home' && event.key !== 'End') ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  ) {
    return false
  }
  // plain Home/End scroll on macOS and never move an input caret
  return event.shiftKey
}
