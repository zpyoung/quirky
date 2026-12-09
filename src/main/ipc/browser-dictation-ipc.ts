import { ipcMain, webContents } from 'electron'
import { browserManager } from '../browser/browser-manager'
import { insertDictationTextIntoGuest } from '../browser/dictation/browser-guest-dictation-text'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

// Page operations exclude document previews, which have no registered guest page.
function pageGuest(event: Electron.IpcMainInvokeEvent, browserPageId: unknown) {
  if (!isTrustedBrowserRenderer(event.sender) || typeof browserPageId !== 'string') {
    return null
  }
  const guestId = browserManager.getGuestWebContentsId(browserPageId)
  const guest = guestId === null ? undefined : webContents.fromId(guestId)
  return guest && !guest.isDestroyed() ? guest : null
}

export function registerBrowserDictationHandlers(): void {
  ipcMain.removeHandler('browser:insertDictationText')
  ipcMain.handle(
    'browser:insertDictationText',
    (event, args: { browserPageId: string; text: unknown }): Promise<boolean> | false => {
      const guest = pageGuest(event, args?.browserPageId)
      return guest && typeof args.text === 'string' && args.text
        ? insertDictationTextIntoGuest(guest, args.text).catch(() => false)
        : false
    }
  )
}
