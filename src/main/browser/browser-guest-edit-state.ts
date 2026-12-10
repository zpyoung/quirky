import { BROWSER_GUEST_EDIT_REPORT_CHANNEL } from '../../shared/browser-guest-discard-protection'

const editedGuests = new WeakSet<Electron.WebContents>()

export function hasBrowserGuestEdits(guest: Electron.WebContents): boolean {
  return editedGuests.has(guest)
}

/** Remembers which guests hold typed input the page has not navigated away from. */
export function trackBrowserGuestEdits(guest: Electron.WebContents): () => void {
  const onIpcMessage = (_event: Electron.Event, channel: string): void => {
    if (channel === BROWSER_GUEST_EDIT_REPORT_CHANNEL) {
      editedGuests.add(guest)
    }
  }
  // A new document starts clean; same-document navigation keeps the page's edits.
  const onNavigate = (): void => {
    editedGuests.delete(guest)
  }
  guest.on('ipc-message', onIpcMessage)
  guest.on('did-navigate', onNavigate)
  return () => {
    editedGuests.delete(guest)
    if (!guest.isDestroyed()) {
      guest.off('ipc-message', onIpcMessage)
      guest.off('did-navigate', onNavigate)
    }
  }
}
