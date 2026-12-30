import { BaseWindow, WebContentsView } from 'electron'
import {
  createPopupOriginBarDocument,
  POPUP_ORIGIN_BAR_HEIGHT
} from '../../shared/browser-popup-origin-bar'
import { isBackgroundLaunch } from '../window/foreground-activation-policy'
import {
  discardBrowserPopupContents,
  prepareNativeBrowserPopup
} from './browser-popup-native-window'
import { MIN_POPUP_CONTENT_HEIGHT, MIN_POPUP_CONTENT_WIDTH } from './popup-window-minimum-size'
import { describeCommittedPopupOrigin } from './popup-committed-origin'
export { describePopupOrigin } from './popup-origin-description'

// Why: Electron passes the pre-created popup WebContents through the
// createWindow options (present at runtime, absent from the published d.ts).
// Adopting it — instead of constructing fresh contents — is what preserves
// window.opener and the inherited session that OAuth/SSO popups depend on.
export type PopupChildWindowOptions = Electron.BrowserWindowConstructorOptions & {
  webContents?: Electron.WebContents
  nativeWindow?: Electron.BrowserWindow
  // Why: a Cmd/Ctrl+Shift-clicked link hands over no page; only a GET may be reloaded by URL.
  loadInitialUrl?: boolean
  // Referrer when main loads a noopener GET popup directly without CreateNewWindow.
  initialLoadOptions?: Electron.LoadURLOptions
}

export type PopupOriginBarWindow = {
  contentWebContents: Electron.WebContents
  close: () => void
  onClosed: (listener: () => void) => void
}

export { POPUP_ORIGIN_BAR_HEIGHT }

const DEFAULT_POPUP_CONTENT_WIDTH = 800
const DEFAULT_POPUP_CONTENT_HEIGHT = 600

const ORIGIN_BAR_URL = `data:text/html;charset=utf-8,${encodeURIComponent(
  createPopupOriginBarDocument()
)}`

function clampPopupContentSize(options: PopupChildWindowOptions): {
  width: number
  height: number
} {
  return {
    width: Math.max(MIN_POPUP_CONTENT_WIDTH, options.width ?? DEFAULT_POPUP_CONTENT_WIDTH),
    height: Math.max(MIN_POPUP_CONTENT_HEIGHT, options.height ?? DEFAULT_POPUP_CONTENT_HEIGHT)
  }
}

// Fail-closed teardown: the window never loads, and late onClosed listeners still fire so the
// caller's popup bookkeeping cannot leak an entry for a window that no longer exists.
function closeUnpreparedPopup(
  window: BaseWindow,
  contentWebContents: Electron.WebContents,
  originBarWebContents: Electron.WebContents
): PopupOriginBarWindow {
  const closedListeners: (() => void)[] = []
  let closed = false
  window.once('closed', () => {
    closed = true
    for (const listener of closedListeners.splice(0)) {
      listener()
    }
  })
  // Why: a plain close() lets an adopted link's pending first request reach the server.
  discardBrowserPopupContents(contentWebContents)
  if (!originBarWebContents.isDestroyed()) {
    originBarWebContents.close()
  }
  if (!window.isDestroyed()) {
    window.close()
  }
  return {
    contentWebContents,
    close: (): void => {
      if (!window.isDestroyed()) {
        window.close()
      }
    },
    onClosed: (listener: () => void): void => {
      if (closed) {
        listener()
        return
      }
      closedListeners.push(listener)
    }
  }
}

/**
 * Hosts a guest-opened popup inside an Quirky-built window whose top strip is a
 * separate, Quirky-controlled WebContentsView showing the popup's current
 * origin. A default Electron child window has no address bar, so arbitrary
 * web content could open windows whose destination the user cannot verify.
 */
export function openPopupWithOriginBar(
  options: PopupChildWindowOptions,
  initialUrl: string,
  // Why: the only point that provably precedes the popup's first load — per-WebContents policy
  // that must hold before content runs (route-guest WebRTC) has to be applied here or not at all.
  prepareContent?: (contents: Electron.WebContents) => boolean
): PopupOriginBarWindow {
  if (options.nativeWindow) {
    return prepareNativeBrowserPopup(options.nativeWindow, prepareContent)
  }
  const { width, height } = clampPopupContentSize(options)
  const window = new BaseWindow({
    width,
    height: height + POPUP_ORIGIN_BAR_HEIGHT,
    // Why: window.open features request a content size; without this the
    // native frame eats into the popup's viewport.
    useContentSize: true,
    ...(typeof options.x === 'number' && typeof options.y === 'number'
      ? { x: options.x, y: options.y }
      : {}),
    minWidth: MIN_POPUP_CONTENT_WIDTH,
    minHeight: MIN_POPUP_CONTENT_HEIGHT + POPUP_ORIGIN_BAR_HEIGHT,
    title: 'about:blank',
    // Why: Linux attaches Quirky's app menu to every window, including web popups.
    autoHideMenuBar: true,
    show:
      Boolean(options.webContents || options.loadInitialUrl) &&
      !isBackgroundLaunch() &&
      options.show !== false
  })

  // Why: the origin bar renders only Quirky's own data: URL and must stay
  // isolated from the (arbitrary) popup content below it.
  const originBarView = new WebContentsView({
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  const originBarWebContents = originBarView.webContents
  const contentView = new WebContentsView({
    // Why: Electron rejects an explicitly undefined webContents; omitting it
    // lets WebContentsView create contents for Cmd/Ctrl-click popups.
    ...(options.webContents === undefined ? {} : { webContents: options.webContents }),
    webPreferences: options.webPreferences
  })
  window.contentView.addChildView(contentView)
  window.contentView.addChildView(originBarView)

  const layoutViews = (): void => {
    const bounds = window.getContentBounds()
    originBarView.setBounds({ x: 0, y: 0, width: bounds.width, height: POPUP_ORIGIN_BAR_HEIGHT })
    contentView.setBounds({
      x: 0,
      y: POPUP_ORIGIN_BAR_HEIGHT,
      width: bounds.width,
      height: Math.max(0, bounds.height - POPUP_ORIGIN_BAR_HEIGHT)
    })
  }
  window.on('resize', layoutViews)
  // Why: Alt-revealing the auto-hidden menu bar shrinks the content area without resizing the window.
  window.contentView.on('bounds-changed', layoutViews)
  // Why: HTML5 fullscreen makes the whole window fullscreen. resize covers
  // this on macOS, but re-pin on the explicit events too so the origin bar
  // provably stays above fullscreen content on every platform.
  window.on('enter-full-screen', layoutViews)
  window.on('leave-full-screen', layoutViews)
  layoutViews()

  const contentWebContents = contentView.webContents
  if (
    (!options.webContents && !options.loadInitialUrl) ||
    (prepareContent && !prepareContent(contentWebContents))
  ) {
    return closeUnpreparedPopup(window, contentWebContents, originBarWebContents)
  }
  const renderOrigin = (): void => {
    const { label, insecure } = describeCommittedPopupOrigin(contentWebContents)
    // Why: origin is the title only until the page supplies one — the bar
    // below stays the trust surface, so the native title bar can show the
    // page title (Chrome popup behavior) instead of doubling the origin.
    // Re-asserting on navigation stops a stale title outliving its origin.
    if (!window.isDestroyed()) {
      window.setTitle(label)
    }
    // Why: textContent + JSON encoding — the URL is attacker-controlled and
    // must never be interpolated into the bar's markup.
    void originBarWebContents
      .executeJavaScript(
        `document.body.classList.toggle('insecure', ${insecure ? 'true' : 'false'});` +
          `document.getElementById('origin').textContent = ${JSON.stringify(label)};`
      )
      .catch(() => {})
  }
  originBarWebContents.once('did-finish-load', renderOrigin)
  void originBarWebContents.loadURL(ORIGIN_BAR_URL)

  contentWebContents.on('did-navigate', renderOrigin)
  const handleInPageNavigate = (
    _event: Electron.Event,
    _url: string,
    isMainFrame: boolean
  ): void => {
    if (isMainFrame) {
      renderOrigin()
    }
  }
  contentWebContents.on('did-navigate-in-page', handleInPageNavigate)
  const handleLoadFailure = (
    _event: Electron.Event,
    _errorCode: number,
    _errorDescription: string,
    _url: string,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame) {
      return
    }
    // Error documents omit did-navigate; read the committed frame, never the failed target.
    renderOrigin()
  }
  contentWebContents.on('did-fail-load', handleLoadFailure)
  // Why: origin writes fail silently if the bar is mid-load; re-asserting at
  // load completion means a dropped write can never leave a stale origin up
  // for the lifetime of the page.
  contentWebContents.on('did-finish-load', renderOrigin)
  const handlePageTitleUpdated = (event: Electron.Event, title: string): void => {
    event.preventDefault()
    if (
      !window.isDestroyed() &&
      title &&
      describeCommittedPopupOrigin(contentWebContents).label !== 'about:blank'
    ) {
      window.setTitle(title)
    }
  }
  contentWebContents.on('page-title-updated', handlePageTitleUpdated)
  renderOrigin()

  if (options.loadInitialUrl && !options.webContents) {
    void contentWebContents.loadURL(initialUrl, options.initialLoadOptions).catch(() => {})
  }

  const closedListeners: (() => void)[] = []
  const handleContentDestroyed = (): void => {
    if (!window.isDestroyed()) {
      window.close()
    }
  }
  contentWebContents.once('destroyed', handleContentDestroyed)
  window.once('closed', () => {
    if (!contentWebContents.isDestroyed()) {
      contentWebContents.off('destroyed', handleContentDestroyed)
      contentWebContents.off('did-navigate', renderOrigin)
      contentWebContents.off('did-navigate-in-page', handleInPageNavigate)
      contentWebContents.off('did-fail-load', handleLoadFailure)
      contentWebContents.off('did-finish-load', renderOrigin)
      contentWebContents.off('page-title-updated', handlePageTitleUpdated)
      // Why: close() (not destroy) so the page's unload handlers run — OAuth
      // pages often notify the opener from unload.
      contentWebContents.close()
    }
    // Why: BaseWindow does not destroy child WebContentsView contents when it closes.
    if (!originBarWebContents.isDestroyed()) {
      originBarWebContents.close()
    }
    for (const listener of closedListeners) {
      listener()
    }
  })

  return {
    contentWebContents,
    close: (): void => {
      if (!window.isDestroyed()) {
        window.close()
      }
    },
    onClosed: (listener: () => void): void => {
      closedListeners.push(listener)
    }
  }
}
