/** Explicit launcher/tab activation may need to refocus a conversation already on screen. */
export function focusFloatingAvatarPane(): void {
  if (typeof document === 'undefined') {
    return
  }
  const pane = document.querySelector<HTMLElement>(
    '[data-floating-terminal-panel][aria-hidden="false"] [data-testid="avatar-pane"]'
  )
  if (!pane || pane.closest('[aria-hidden="true"]')) {
    return
  }
  const composer = pane.querySelector<HTMLElement>(
    '[contenteditable="true"], textarea:not(:disabled), input:not(:disabled), [role="textbox"][tabindex]:not([aria-readonly="true"])'
  )
  if (composer) {
    composer.focus({ preventScroll: true })
  } else {
    // Stopped sessions remain readable and focusable without activating a recovery/send path.
    pane.tabIndex = -1
    pane.focus({ preventScroll: true })
  }
}
