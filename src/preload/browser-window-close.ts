import {
  installBrowserWindowCloseGuard,
  PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL
} from './browser-window-close-installation'
import {
  installBrowserGuestLinkChordClickReport,
  PRELOAD_BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL
} from './browser/links/browser-guest-link-chord-click-report'
import { installHistorySwipeWheel } from './history-swipe/history-swipe-wheel'
import type { ContextBridge, IpcRenderer } from 'electron'

// Why: raw require keeps the sandboxed preload standalone in the main-process CJS build.
const electron: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'on' | 'send' | 'sendToHost'>
} = require('electron')
const { contextBridge, ipcRenderer } = electron

contextBridge.executeInMainWorld({
  func: installBrowserWindowCloseGuard,
  args: [() => ipcRenderer.sendToHost(PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL)]
})

installBrowserGuestLinkChordClickReport((click) =>
  ipcRenderer.send(PRELOAD_BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, click)
)

if (process.platform === 'darwin' && process.isMainFrame) {
  installHistorySwipeWheel({
    send: (channel, wheel) => ipcRenderer.send(channel, wheel),
    on: (channel, listener) => ipcRenderer.on(channel, (_event, payload) => listener(payload))
  })
}
