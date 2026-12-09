import type { BrowserGuestLinkChordClick } from '../../../shared/browser-guest-link-chord-click'

/** Why written out: the sandboxed preload can't load shared chunks; the test pins it to the shared constant. */
export const PRELOAD_BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL = 'browser:guestLinkChordClick'

/** Electron omits modifiers on guest mouse events, so the isolated world reports trusted Shift+Cmd/Ctrl primary clicks. */
export function installBrowserGuestLinkChordClickReport(
  send: (click: BrowserGuestLinkChordClick) => void
): void {
  const report = (event: MouseEvent): void => {
    if (
      event.isTrusted &&
      event.button === 0 &&
      event.shiftKey &&
      !event.altKey &&
      (event.metaKey || event.ctrlKey)
    ) {
      send({
        shiftKey: true,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: false
      })
    }
  }
  // Capture on window runs before page listeners can stop propagation.
  window.addEventListener('click', report, true)
}
