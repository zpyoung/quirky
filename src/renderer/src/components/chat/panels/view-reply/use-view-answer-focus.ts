import { useCallback, useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react'

const CONTROL = '[data-view-control]'

export type ViewAnswerFocus = {
  cardRef: RefObject<HTMLElement | null>
  statusRef: RefObject<HTMLDivElement | null>
  onFocus: (event: FocusEvent<HTMLElement>) => void
  onBlur: (event: FocusEvent<HTMLElement>) => void
  focusField: (id: string) => void
  focusFirstControl: () => void
}

/** Keeps a keyboard's place in a card whose controls come and go, and reports the person reaching
 *  or leaving them. It moves focus only when the card itself held it. */
export function useViewAnswerFocus(reached: () => void, left: () => void): ViewAnswerFocus {
  const cardRef = useRef<HTMLElement>(null)
  const statusRef = useRef<HTMLDivElement>(null)
  const held = useRef(false)
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!held.current || !card) {
      return
    }
    const active = card.ownerDocument.activeElement
    // removing or disabling the focused control leaves the focus on the page, not on anything else
    if (active === null || active === card.ownerDocument.body || active.matches(':disabled')) {
      statusRef.current?.focus({ preventScroll: true })
    }
  })
  const focusField = useCallback(
    (id: string) =>
      cardRef.current?.querySelector<HTMLElement>(`[data-view-field="${id}"] ${CONTROL}`)?.focus(),
    []
  )
  const focusFirstControl = useCallback(
    () => cardRef.current?.querySelector<HTMLElement>(CONTROL)?.focus(),
    []
  )
  return {
    cardRef,
    statusRef,
    onFocus: (event) => {
      held.current = true
      if (event.target.closest(CONTROL)) {
        reached()
      }
    },
    onBlur: (event) => {
      const card = event.currentTarget
      // a window that loses focus blurs its control too, but keeps it as the active element
      const next = event.relatedTarget ?? card.ownerDocument.activeElement
      if (next instanceof Node && card.contains(next)) {
        return
      }
      held.current = false
      left()
    },
    focusField,
    focusFirstControl
  }
}
