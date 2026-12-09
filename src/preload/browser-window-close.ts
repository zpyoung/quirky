import {
  installBrowserWindowCloseGuard,
  PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL
} from './browser-window-close-installation'
import {
  installBrowserGuestLinkChordClickReport,
  PRELOAD_BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL
} from './browser/links/browser-guest-link-chord-click-report'
import {
  installBrowserGuestNoOpenerNavigationReport,
  PRELOAD_BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL
} from './browser/links/browser-guest-noopener-navigation-report'
import {
  installBrowserGuestSharedWorkerGuard,
  PRELOAD_BROWSER_SHARED_WORKER_POISONED_CHANNEL
} from './browser/workers/browser-guest-shared-worker-guard'
import {
  installBrowserGuestEditReport,
  PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL
} from './browser/edit-protection/browser-guest-edit-report'
import {
  installBrowserGuestDarkScrollbar,
  PRELOAD_BROWSER_GUEST_NATIVE_THEME_UPDATED,
  PRELOAD_BROWSER_TAB_SCROLLBARS_ARGUMENT
} from './browser/scrollbars/browser-guest-dark-scrollbar'
import { installBrowserWindowPrompt } from './browser-window-prompt-installation'
import { installHistorySwipeWheel } from './history-swipe/history-swipe-wheel'
import type { ContextBridge, IpcRenderer, WebFrame } from 'electron'

// Why: raw require keeps the sandboxed preload standalone in the main-process CJS build.
const electron: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'on' | 'send' | 'sendToHost'>
  webFrame: WebFrame
} = require('electron')
const { contextBridge, ipcRenderer, webFrame } = electron

contextBridge.executeInMainWorld({
  func: installBrowserWindowCloseGuard,
  args: [() => ipcRenderer.sendToHost(PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL)]
})

installBrowserGuestLinkChordClickReport((click) =>
  ipcRenderer.send(PRELOAD_BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, click)
)

installBrowserGuestNoOpenerNavigationReport((report) =>
  ipcRenderer.send(PRELOAD_BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL, report)
)

const swKey = Symbol.for(PRELOAD_BROWSER_SHARED_WORKER_POISONED_CHANNEL)
const markSw = (): unknown =>
  Object.defineProperty(globalThis, swKey, { configurable: true, value: true })
ipcRenderer.on(PRELOAD_BROWSER_SHARED_WORKER_POISONED_CHANNEL, markSw)
contextBridge.executeInMainWorld({
  func: installBrowserGuestSharedWorkerGuard,
  args: [() => Object.getOwnPropertyDescriptor(globalThis, swKey)?.value === true]
})

installBrowserGuestEditReport(() => ipcRenderer.send(PRELOAD_BROWSER_GUEST_EDIT_REPORT_CHANNEL))

if (process.platform === 'darwin' && process.isMainFrame) {
  installHistorySwipeWheel({
    send: (channel, wheel) => ipcRenderer.send(channel, wheel),
    on: (channel, listener) => ipcRenderer.on(channel, (_event, payload) => listener(payload))
  })
}

if (process.isMainFrame && process.argv.includes(PRELOAD_BROWSER_TAB_SCROLLBARS_ARGUMENT)) {
  installBrowserGuestDarkScrollbar(webFrame, (listener) =>
    ipcRenderer.on(PRELOAD_BROWSER_GUEST_NATIVE_THEME_UPDATED, listener)
  )
}

// Every frame this preload runs in also got Electron's throwing prompt.
contextBridge.executeInMainWorld({ func: installBrowserWindowPrompt, args: [] })
