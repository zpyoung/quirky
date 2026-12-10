import type { WebContents } from 'electron'

export type BrowserRouteGuestPopupWindow = {
  contentWebContents: WebContents
  close: () => void
  onClosed: (listener: () => void) => void
}

// Why: OAuth may request size/position, but remote content must not create deceptive or
// inescapable native chrome. Mirrors the local popup path's window hardening.
export const ROUTE_POPUP_WINDOW_OPTIONS = {
  alwaysOnTop: false,
  closable: true,
  focusable: true,
  frame: true,
  fullscreen: false,
  kiosk: false,
  modal: false,
  movable: true,
  opacity: 1,
  show: true,
  simpleFullscreen: false,
  skipTaskbar: false,
  titleBarStyle: 'default',
  transparent: false,
  webPreferences: {
    allowRunningInsecureContent: false,
    contextIsolation: true,
    nodeIntegration: false,
    // Sandboxed and without Node, this only runs the session's preloads (the passkey watch) in iframes.
    nodeIntegrationInSubFrames: true,
    sandbox: true,
    webviewTag: false
  }
} satisfies Electron.BrowserWindowConstructorOptions
