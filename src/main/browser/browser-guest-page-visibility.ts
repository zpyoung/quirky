import { ipcMain } from 'electron'
import { BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL } from '../../shared/browser-guest-page-visibility'

const ELECTRON_GUEST_VISIBILITY_CHANNEL = 'GUEST_INSTANCE_VISIBILITY_CHANGE'
type FollowedGuest = { page: DocumentVisibilityState; windowHidden: boolean }
const followedGuests = new WeakMap<Electron.WebContents, FollowedGuest>()

type InternalSender = { _sendInternal: (channel: string, ...args: unknown[]) => void }

function hasInternalSender<T extends object>(target: T): target is T & InternalSender {
  return '_sendInternal' in target && typeof target._sendInternal === 'function'
}

export function listenForBrowserGuestPageVisibility(): void {
  ipcMain.on(BROWSER_GUEST_PAGE_VISIBILITY_CHANNEL, (event, state: unknown) => {
    const guest = event.sender
    const frame = event.senderFrame
    if (
      (state !== 'visible' && state !== 'hidden') ||
      !frame ||
      frame.detached ||
      guest.getType() !== 'webview' ||
      !hasInternalSender(frame)
    ) {
      return
    }
    if (frame !== guest.mainFrame) {
      frame._sendInternal(ELECTRON_GUEST_VISIBILITY_CHANNEL, state)
      return
    }
    if (!hasInternalSender(guest)) {
      return
    }
    let followed = followedGuests.get(guest)
    if (followed) {
      followed.page = state
    } else {
      const visibility: FollowedGuest = { page: state, windowHidden: false }
      const send = guest._sendInternal.bind(guest)
      // Electron's window visibility broadcast must not mark a background tab visible.
      guest._sendInternal = (channel, ...args) => {
        if (channel === ELECTRON_GUEST_VISIBILITY_CHANNEL) {
          visibility.windowHidden = args[0] === 'hidden'
          send(channel, visibility.windowHidden ? 'hidden' : visibility.page)
        } else {
          send(channel, ...args)
        }
      }
      followedGuests.set(guest, visibility)
      followed = visibility
    }
    frame._sendInternal(ELECTRON_GUEST_VISIBILITY_CHANNEL, followed.windowHidden ? 'hidden' : state)
  })
}
