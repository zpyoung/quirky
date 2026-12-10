import type { PointerEvent } from 'react'

export function preventSecondaryTabMenuSelection(event: PointerEvent): void {
  // Radix selects on pointer-up even when the press opened the menu under the cursor.
  if (event.button === 2) {
    event.preventDefault()
    event.stopPropagation()
  }
}
