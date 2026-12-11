import type { ContextBridge, IpcRenderer } from 'electron'
import { isHeaderRewriteSiteHost } from '../shared/browser-site-hosts'
import { BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL } from '../shared/browser-subframe-unload'
import { watchBrowserBeforeUnload } from './browser/edit-protection/browser-beforeunload-protection'
import {
  installBrowserGuestEditReport,
  PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL
} from './browser/edit-protection/browser-guest-edit-report'

const {
  contextBridge,
  ipcRenderer
}: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send'>
} = require('electron')

if (!process.isMainFrame) {
  installBrowserGuestEditReport(() => ipcRenderer.send(PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL))
}

if (!process.isMainFrame && isHeaderRewriteSiteHost(location.hostname.toLowerCase())) {
  window.addEventListener('pagehide', () =>
    ipcRenderer.send(BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL)
  )
}

let reportedVisibility: DocumentVisibilityState | undefined
function reportVisibility(force: boolean): void {
  // Electron overrides visibilityState but leaves Chromium's prefixed property intact.
  const state = 'webkitVisibilityState' in document ? document.webkitVisibilityState : null
  if ((state === 'visible' || state === 'hidden') && (force || state !== reportedVisibility)) {
    reportedVisibility = state
    ipcRenderer.send('browser:guestPageVisibility', state)
  }
}

document.addEventListener('visibilitychange', () => reportVisibility(false))
document.addEventListener('DOMContentLoaded', () => reportVisibility(true), { once: true })
reportVisibility(false)

try {
  contextBridge.executeInMainWorld({
    func: watchBrowserBeforeUnload,
    args: [() => ipcRenderer.send(PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL)]
  })
} catch {
  // Without a working probe, this document must not be discarded automatically.
  ipcRenderer.send(PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL)
}
