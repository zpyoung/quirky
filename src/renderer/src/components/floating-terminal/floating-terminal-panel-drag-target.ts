const DRAG_SURFACE = '[data-tab-group-strip-id],[data-floating-terminal-drag-handle]'
const NO_DRAG =
  'button,input,textarea,select,[role="menu"],[role="menuitem"],[data-tab-id],[data-testid="sortable-tab"],[data-client-hosted-browser-row-id],[data-floating-terminal-no-drag]'

export function getFloatingTerminalDragSurface(target: EventTarget): Element | null {
  return target instanceof Element && !target.closest(NO_DRAG) ? target.closest(DRAG_SURFACE) : null
}
