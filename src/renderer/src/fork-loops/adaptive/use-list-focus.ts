import { useLayoutEffect, useRef, type RefObject } from 'react'

/** Marks what gets the focus for a row of the list, and the button that adds one. */
export const LIST_ROW_FOCUS = { 'data-list-row-focus': '' } as const
export const LIST_ADD_FOCUS = { 'data-list-add-focus': '' } as const

/**
 * Keeps keyboard focus in an editable list when the button someone used disappears or turns off.
 * Call `keepAt` with the row that focus should go to in that case, along with the change itself.
 */
export function useListFocus(): {
  ref: RefObject<HTMLElement | null>
  keepAt: (row: number) => void
} {
  const ref = useRef<HTMLElement>(null)
  const pending = useRef<number | null>(null)
  useLayoutEffect(() => {
    const row = pending.current
    pending.current = null
    const active = document.activeElement
    if (
      row === null ||
      !ref.current ||
      (ref.current.contains(active) && !active?.matches(':disabled'))
    ) {
      return
    }
    const rows = ref.current.querySelectorAll('[data-list-row-focus]')
    const target =
      rows.item(Math.min(row, rows.length - 1))?.querySelector<HTMLElement>('button') ??
      ref.current.querySelector<HTMLElement>('[data-list-add-focus]')
    target?.focus()
  })
  return { ref, keepAt: (row) => (pending.current = row) }
}
