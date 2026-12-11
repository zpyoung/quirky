import type { ContextBridge, IpcRenderer } from 'electron'
import {
  installBrowserGuestEditReport,
  PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL
} from './browser/edit-protection/browser-guest-edit-report'
import { installBrowserWindowPrompt } from './browser-window-prompt-installation'

// Offscreen guests have no desktop embedder for the close guard and theme hooks.
const {
  contextBridge,
  ipcRenderer
}: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send'>
} = require('electron')

contextBridge.executeInMainWorld({ func: installBrowserWindowPrompt, args: [] })
if (process.isMainFrame) {
  installBrowserGuestEditReport(() => ipcRenderer.send(PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL))
}
