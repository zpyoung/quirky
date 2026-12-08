const OVERLAY_SELECTOR = "[data-slot='dialog-overlay'], [data-slot='sheet-overlay']"
const OVERLAY_ATTRIBUTE = 'data-modal-overlay-open'

export const MODAL_OVERLAY_SELECTOR = OVERLAY_SELECTOR

// a closing overlay stays mounted through its fade and must not keep toasts lowered
const OPEN_OVERLAY_CHILD_SELECTOR = `:scope > :is(${OVERLAY_SELECTOR}):not([data-state='closed'])`

/** Whether a Dialog or Sheet backdrop is open; Radix menus and selects are not modals for this. */
export function isModalOverlayOpen(body: HTMLElement): boolean {
  return body.querySelector(OPEN_OVERLAY_CHILD_SELECTOR) !== null
}

/**
 * Mirrors the open backdrop onto a body attribute for CSS and reports changes. Overlays portal as
 * direct body children, so watching those and their state keeps the callback off app mutations.
 */
export function subscribeModalOverlay(onChange: () => void): () => void {
  const body = document.body
  const observer = new MutationObserver(() => sync())
  const sync = (): void => {
    for (const overlay of body.querySelectorAll(`:scope > :is(${OVERLAY_SELECTOR})`)) {
      observer.observe(overlay, { attributes: true, attributeFilter: ['data-state'] })
    }
    body.toggleAttribute(OVERLAY_ATTRIBUTE, isModalOverlayOpen(body))
    onChange()
  }
  sync()
  observer.observe(body, { childList: true })
  return () => {
    observer.disconnect()
    body.removeAttribute(OVERLAY_ATTRIBUTE)
  }
}
