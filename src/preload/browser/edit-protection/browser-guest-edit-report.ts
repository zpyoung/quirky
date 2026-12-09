/** Why written out: the sandboxed preload can't load shared chunks; the test pins it to the shared constant. */
export const PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL = 'browser:guestEditReport'

/** Reports the first trusted edit of a document; page scripts cannot dispatch trusted events or report clean. */
export function installBrowserGuestEditReport(send: () => void): void {
  let reported = false
  const edited = (event: Event): void => {
    if (!event.isTrusted || reported) {
      return
    }
    reported = true
    send()
  }
  // Capture on window runs before page listeners can stop propagation.
  window.addEventListener('input', edited, true)
  window.addEventListener('change', edited, true)
}
