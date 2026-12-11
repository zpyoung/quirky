import type { IpcRenderer } from 'electron'
import {
  installBrowserGuestEditReport,
  PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL
} from './browser/edit-protection/browser-guest-edit-report'

// Serve pages run in offscreen windows with no <webview> host, so they take only the guest
// preload's edit observer; its close guard and theme hooks need a desktop embedder.
const { ipcRenderer }: { ipcRenderer: Pick<IpcRenderer, 'send'> } = require('electron')
if (process.isMainFrame) {
  installBrowserGuestEditReport(() => ipcRenderer.send(PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL))
}
