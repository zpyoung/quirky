/** A restored draft was not opened by the user just now, so it only takes focus nobody else holds. */
export function focusDiffCommentDraft(textarea: HTMLTextAreaElement, restored: boolean): void {
  if (!restored) {
    textarea.focus()
    return
  }
  if (document.activeElement !== document.body) {
    return
  }
  textarea.focus({ preventScroll: true })
  textarea.setSelectionRange(textarea.value.length, textarea.value.length)
}
