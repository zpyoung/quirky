/** An unsaved note's card, across rebuilds: a new note's slot, or an open edit and its note. */
export type UnsavedNoteCard = { heldBy: object; commentId?: string }

let lastFocusedCard: UnsavedNoteCard | null = null

export function recordNoteCardFocus(card: UnsavedNoteCard): void {
  lastFocusedCard = card
}

// Cards torn down together race for focus on return, and typing must not land in another note.
function anotherCardWasFocusedLast(card: UnsavedNoteCard): boolean {
  return (
    lastFocusedCard !== null &&
    (lastFocusedCard.heldBy !== card.heldBy || lastFocusedCard.commentId !== card.commentId)
  )
}

/** A restored card was not opened by the user just now, so it only takes focus nobody else holds. */
export function focusNoteCard(
  textarea: HTMLTextAreaElement,
  { restored, card }: { restored: boolean; card?: UnsavedNoteCard }
): void {
  if (!restored) {
    if (card) {
      recordNoteCardFocus(card)
    }
    textarea.focus()
    return
  }
  if (document.activeElement !== document.body || (card && anotherCardWasFocusedLast(card))) {
    return
  }
  textarea.focus({ preventScroll: true })
  textarea.setSelectionRange(textarea.value.length, textarea.value.length)
}
