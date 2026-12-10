import { webContents, type WebContents } from 'electron'
import { browserManager } from '../browser-manager'
import { browserExtensionOwnerForSession } from './browser-extension-sessions'

export function getBrowserExtensionPageTarget(host: WebContents, browserPageId: string) {
  const guestId = browserManager.getGuestWebContentsId(browserPageId)
  const guest = guestId === null ? null : webContents.fromId(guestId)
  if (
    !guest ||
    guest.isDestroyed() ||
    guest.getType() !== 'webview' ||
    guest.hostWebContents !== host
  ) {
    return null
  }
  const owner = browserExtensionOwnerForSession(guest.session)
  return owner ? { guest, ...owner } : null
}
