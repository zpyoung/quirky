import { ipcMain, webContents } from 'electron'
import {
  BROWSER_AGENT_LEAD_CHANNEL,
  BROWSER_AGENT_LEAD_QUERY_CHANNEL,
  BROWSER_PRINT_REFUSED_CHANNEL,
  BROWSER_PRINTS_HERE_CHANNEL
} from '../../shared/browser-print-dialog'
import { browserManager } from './browser-manager'
import {
  listBrowserRouteGuestPopups,
  resolveBrowserRouteGuestPopupOpener
} from './browser-route-guest-popup-ownership'

export function listenForBrowserPrintDialogs(): void {
  ipcMain.on(BROWSER_AGENT_LEAD_QUERY_CHANNEL, (event) => {
    event.reply(BROWSER_AGENT_LEAD_CHANNEL, browserManager.isAgentLedGuest(event.sender.id))
    event.reply(BROWSER_PRINTS_HERE_CHANNEL, !browserManager.isListedAsServerPage(event.sender.id))
  })
  ipcMain.on(BROWSER_PRINT_REFUSED_CHANNEL, (event) => {
    browserManager.reportHeldPrint(event.sender.id, event.senderFrame ?? null)
  })
  browserManager.setAgentLeadListener((guestId, led) => {
    publishAgentLead(guestId, led)
    for (const popupId of listBrowserRouteGuestPopups()) {
      if (resolveBrowserRouteGuestPopupOpener(popupId) === guestId) {
        publishAgentLead(popupId, led)
      }
    }
  })
}

function publishAgentLead(guestId: number, led: boolean): void {
  const guest = webContents.fromId(guestId)
  if (!guest || guest.isDestroyed()) {
    return
  }
  try {
    for (const frame of guest.mainFrame.framesInSubtree) {
      if (!frame.detached) {
        frame.send(BROWSER_AGENT_LEAD_CHANNEL, led)
      }
    }
  } catch {
    // The guest may have retired before the frame message was sent.
  }
}
