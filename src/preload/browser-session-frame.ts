import type { IpcRenderer } from 'electron'
import { isHeaderRewriteSiteHost } from '../shared/browser-site-hosts'
import { BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL } from '../shared/browser-subframe-unload'

const { ipcRenderer }: { ipcRenderer: Pick<IpcRenderer, 'send'> } = require('electron')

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
