import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { QUIRKY_BROWSER_PARTITION } from '../../shared/constants'
import { QUIRKY_BROWSER_GUEST_WEB_PREFERENCES } from '../../shared/browser-guest-web-preferences'
import { mapSettledWithConcurrency } from '../../shared/map-with-concurrency'
import type { BrowserBackend, BrowserBackendCreateTab } from './browser-backend'
import type { BrowserManager } from './browser-manager'
import type { AgentBrowserBridge } from './agent-browser-bridge'
import { browserSessionRegistry } from './browser-session-registry'
import {
  installBrowserJavaScriptDialogs,
  invalidateScopedBrowserJavaScriptDialog
} from './browser-javascript-dialogs'
import { markOffscreenBrowserGuest } from './offscreen-page-viewport-capture-gate'
import type { ServeBrowserPageState } from '../runtime/serve-browser-tab-layout'
import { redactKagiSessionToken } from '../../shared/browser-url'
import { browserPopupPageWebContentsId } from './browser-popup-page-id'
import {
  mustKeepOffscreenPage,
  OffscreenPageIdleClock,
  type OffscreenFreedPage
} from './offscreen-page-idle-freeing'

// Why: headless quirky serve has no renderer window to host a <webview>, so each
// browser page is backed by a main-process offscreen BrowserWindow. The window
// is never shown — it exists only so its WebContents can be driven over CDP and
// streamed via the existing screencast path. Verified on macOS and on headless
// Linux under Xvfb (Electron --headless segfaults; a virtual display is
// required there — provisioned in the serve image, not by this code).

const DEFAULT_VIEWPORT_WIDTH = 1280
const DEFAULT_VIEWPORT_HEIGHT = 800
const LOAD_TIMEOUT_MS = 30_000
const OWNER_RETIREMENT_CONCURRENCY = 4

export class OffscreenBrowserBackend implements BrowserBackend {
  private readonly windowsByPageId = new Map<string, BrowserWindow>()
  // Shutdown is terminal for this backend; rejecting creates closes the race
  // where destroyAll snapshots ownership and a new page appears afterward.
  private shutdownStarted = false
  private readonly pendingOwnerRetirements = new Set<Promise<void>>()
  // A freed page's back/forward list, so waking it under the same id feels like it never left.
  private readonly freedPages = new Map<string, OffscreenFreedPage>()
  private readonly firstLoads = new Map<string, Promise<void>>()
  private readonly idleClock: OffscreenPageIdleClock

  constructor(
    private readonly browserManager: BrowserManager,
    private readonly options: {
      getAgentBrowserBridge?: () => Pick<
        AgentBrowserBridge,
        'onPageClosed' | 'isRoutedPage' | 'holdsPageNetworkState'
      > | null
      /** A page's committed address or title changed, so its saved tab can follow. */
      onPageNavigated?: (page: ServeBrowserPageState) => void
      /** Only pages whose tab is saved are freed, since their next use restores them from it. */
      isPageSaved?: (page: { browserPageId: string; worktreeId: string }) => boolean
      /** How long a page may go without a command, capture or viewer before it is freed; 0 keeps it. */
      idleFreeMs?: () => number
    } = {}
  ) {
    this.idleClock = new OffscreenPageIdleClock(() =>
      options.isPageSaved ? (options.idleFreeMs?.() ?? 0) : 0
    )
  }

  async createTab(params: BrowserBackendCreateTab): Promise<{ browserPageId: string }> {
    if (this.shutdownStarted) {
      throw new Error('Offscreen browser backend is shutting down')
    }
    const browserPageId = params.browserPageId ?? randomUUID()
    if (this.windowsByPageId.has(browserPageId)) {
      throw new Error(`Browser page ${browserPageId} already exists`)
    }
    // Why: profiles map to Electron partitions; using the profile's partition
    // makes cookies/storage persist in the same SQLite DB the desktop path uses.
    const profile = params.profileId
      ? browserSessionRegistry.getProfile(params.profileId)
      : browserSessionRegistry.getDefaultProfile()
    const partition = profile?.partition ?? QUIRKY_BROWSER_PARTITION

    const win = new BrowserWindow({
      show: false,
      width: DEFAULT_VIEWPORT_WIDTH,
      height: DEFAULT_VIEWPORT_HEIGHT,
      webPreferences: {
        // Why: offscreen pages are the SSH/headless browser backend; keep their
        // HTML fullscreen behavior aligned with desktop <webview> guests.
        ...QUIRKY_BROWSER_GUEST_WEB_PREFERENCES,
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Sandboxed and without Node, this only runs the session's preloads in iframes too.
        nodeIntegrationInSubFrames: true,
        // Only the edit observer: idle freeing must see typed input, which these windows would hide.
        preload: join(__dirname, 'browser-offscreen-page-preload.js')
      }
    })

    markOffscreenBrowserGuest(win.webContents)
    this.windowsByPageId.set(browserPageId, win)
    installBrowserJavaScriptDialogs(win.webContents, () => null, 'offscreen')

    // Why: register the guest and return immediately so the new tab appears
    // without waiting for the page to finish loading. Previously createTab
    // awaited the full navigation, so clicking "New Browser Tab" did nothing for
    // up to a second on real URLs. The page loads asynchronously and streams
    // once it paints; a failed load leaves the (usable) tab open, matching how a
    // normal browser tab survives a failed navigation.
    const registered = this.browserManager.registerOffscreenGuest({
      browserPageId,
      worktreeId: params.worktreeId,
      sessionProfileId: profile?.id ?? null,
      webContentsId: win.webContents.id
    })
    if (!registered) {
      // Why destroy rather than carry on: the window already exists but carries none of the guest
      // policies registration installs, so leaving it would navigate an unvalidated URL with no
      // policy on it and hand back a page id nothing can drive. The renderer door aborts its mount
      // the same way; this is that abort.
      this.windowsByPageId.delete(browserPageId)
      win.destroy()
      throw new Error(`Browser page ${browserPageId} was refused`)
    }

    // Why only once registration took: this teardown unregisters the page id, and a refused id is
    // one the other authority may own — cancelling its work would be the confusion we just refused.
    // Why at all: if the window dies out from under us (crash, app teardown), drop the registry
    // entry so commands fail cleanly instead of resolving a dead WebContents.
    win.webContents.once('destroyed', () => {
      // Explicit close removes the page first and performs awaited cleanup;
      // only an unexpected destruction still owns the bridge retirement here.
      if (this.windowsByPageId.get(browserPageId) !== win) {
        return
      }
      void this.retirePageOwner(browserPageId)
      this.windowsByPageId.delete(browserPageId)
      this.idleClock.untrack(browserPageId)
      this.browserManager.unregisterGuest(browserPageId)
    })

    const { worktreeId } = params
    const { onPageNavigated } = this.options
    if (worktreeId && onPageNavigated) {
      const report = (): void =>
        onPageNavigated({
          worktreeId,
          pageId: browserPageId,
          url: win.webContents.getURL(),
          title: win.webContents.getTitle()
        })
      // Committed navigations only: a title a page keeps changing (a counter) is not saved each time.
      win.webContents.on('did-navigate-in-page', report)
      win.webContents.on('did-stop-loading', report)
    }

    if (worktreeId && this.options.isPageSaved) {
      const onIdle = (): void => this.freeIdlePage(browserPageId, worktreeId, win, onIdle)
      this.idleClock.track(browserPageId, win.webContents, onIdle)
    }

    const freed = this.freedPages.get(browserPageId)
    this.freedPages.delete(browserPageId)
    const url = params.url || 'about:blank'
    // A woken page comes back with its back/forward list; a failed or superseded restore still
    // left that history, so only an empty page needs the saved URL.
    const load = (): Promise<void> =>
      freed
        ? win.webContents.navigationHistory
            .restore({ entries: freed.entries, index: freed.index })
            .catch(() =>
              win.webContents.navigationHistory.length() > 0 ? undefined : this.loadUrl(win, url)
            )
        : this.loadUrl(win, url)
    const loaded = load().catch((error) => {
      console.warn(
        '[offscreen-browser] page load failed:',
        error instanceof Error ? error.message : String(error)
      )
    })
    this.firstLoads.set(browserPageId, loaded)
    void loaded.finally(() => {
      if (this.firstLoads.get(browserPageId) === loaded) {
        this.firstLoads.delete(browserPageId)
      }
    })

    return { browserPageId }
  }

  /** Settles when the page's first load ends, so a woken page reads like one open all along. */
  whenFirstLoadSettled(browserPageId: string): Promise<void> {
    return this.firstLoads.get(browserPageId) ?? Promise.resolve()
  }

  async closeTab(browserPageId: string): Promise<void> {
    this.freedPages.delete(browserPageId)
    if (
      !this.windowsByPageId.has(browserPageId) &&
      browserPopupPageWebContentsId(browserPageId) !== null &&
      (await this.browserManager.closePopupPage(browserPageId))
    ) {
      return
    }
    await this.releasePage(browserPageId, 'page-closed')
  }

  /** Frees an unused page's renderer; its saved tab stays listed and the next use restores it. */
  private freeIdlePage(
    browserPageId: string,
    worktreeId: string,
    win: BrowserWindow,
    onIdle: () => void
  ): void {
    const isSaved = this.options.isPageSaved
    if (this.windowsByPageId.get(browserPageId) !== win || win.isDestroyed()) {
      return
    }
    if (
      !isSaved?.({ browserPageId, worktreeId }) ||
      mustKeepOffscreenPage(
        browserPageId,
        win.webContents,
        this.options.getAgentBrowserBridge?.() ?? null
      )
    ) {
      this.idleClock.restart(browserPageId, win.webContents, onIdle)
      return
    }
    let entries: Electron.NavigationEntry[]
    let index: number
    try {
      const history = win.webContents.navigationHistory
      entries = history
        .getAllEntries()
        .map((entry) => ({ ...entry, url: redactKagiSessionToken(entry.url) }))
      index = history.getActiveIndex()
    } catch {
      this.idleClock.restart(browserPageId, win.webContents, onIdle)
      return
    }
    // Tabs closed while freed never come back through this backend; drop their history here.
    for (const [pageId, page] of this.freedPages) {
      if (!isSaved({ browserPageId: pageId, worktreeId: page.worktreeId })) {
        this.freedPages.delete(pageId)
      }
    }
    this.freedPages.set(browserPageId, { worktreeId, entries, index })
    // Downloads outlive the page, as they do when its renderer dies.
    void this.releasePage(browserPageId, 'guest-destroyed')
  }

  private async releasePage(
    browserPageId: string,
    reason: 'page-closed' | 'guest-destroyed'
  ): Promise<void> {
    const win = this.windowsByPageId.get(browserPageId)
    this.windowsByPageId.delete(browserPageId)
    this.idleClock.untrack(browserPageId)
    if (win && !win.isDestroyed()) {
      invalidateScopedBrowserJavaScriptDialog(win.webContents.id)
    }
    this.browserManager.unregisterGuest(browserPageId, reason)
    try {
      if (win) {
        await this.retirePageOwner(browserPageId)
      }
    } finally {
      if (win && !win.isDestroyed()) {
        endDebuggerSessions(win)
        win.destroy()
      }
    }
  }

  getWebContentsId(browserPageId: string): number | null {
    const win = this.windowsByPageId.get(browserPageId)
    return win && !win.isDestroyed() ? win.webContents.id : null
  }

  async destroyAll(): Promise<void> {
    this.shutdownStarted = true
    const pageIds = [...this.windowsByPageId.keys()]
    await mapSettledWithConcurrency(pageIds, OWNER_RETIREMENT_CONCURRENCY, (pageId) =>
      this.closeTab(pageId)
    )
    await Promise.all(this.pendingOwnerRetirements)
  }

  private retirePageOwner(browserPageId: string): Promise<void> {
    const bridge = this.options.getAgentBrowserBridge?.()
    if (!bridge) {
      return Promise.resolve()
    }
    const retirement = bridge.onPageClosed(browserPageId).catch(() => {})
    this.pendingOwnerRetirements.add(retirement)
    void retirement.finally(() => this.pendingOwnerRetirements.delete(retirement))
    return retirement
  }

  private async loadUrl(win: BrowserWindow, url: string): Promise<void> {
    const wc = win.webContents
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        // Why: about:blank and slow pages can resolve via timeout without a
        // did-finish-load; treat that as success so the tab is still operable.
        resolve()
      }, LOAD_TIMEOUT_MS)

      const onFinish = (): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve()
      }
      const onFail = (
        _e: unknown,
        errorCode: number,
        errorDescription: string,
        _validatedURL: string,
        isMainFrame: boolean
      ): void => {
        // Why: subframe/iframe (e.g. ad/tracker) load failures also fire
        // did-fail-load. Only the main frame failing means the page itself
        // failed; ignore the rest or an otherwise-usable page gets rejected.
        if (!isMainFrame) {
          return
        }
        if (settled) {
          return
        }
        settled = true
        cleanup()
        // Why: aborted loads (-3) happen on redirects/SPA navigations and are not
        // real failures; the page is still usable.
        if (errorCode === -3) {
          resolve()
          return
        }
        reject(new Error(`${errorDescription} (${errorCode})`))
      }
      const onDestroyed = (): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve()
      }
      const cleanup = (): void => {
        clearTimeout(timer)
        wc.removeListener('did-finish-load', onFinish)
        wc.removeListener('did-fail-load', onFail)
        wc.removeListener('destroyed', onDestroyed)
      }

      wc.on('did-finish-load', onFinish)
      wc.on('did-fail-load', onFail)
      wc.once('destroyed', onDestroyed)
      void wc.loadURL(url).catch(() => {
        // loadURL rejects on aborted navigations; did-fail-load handles the rest.
      })
    })
  }
}

/**
 * Why: destroy() rejects a live screencast's pending CDP command, and the snapshot it was awaiting
 * then calls capturePage on the half-torn-down page, which segfaults Electron (43.7.8). Detaching
 * first emits 'detach' synchronously, so every stream on the page is closed before that resumes.
 */
function endDebuggerSessions(win: BrowserWindow): void {
  const dbg = win.webContents.debugger
  if (!dbg.isAttached()) {
    return
  }
  try {
    dbg.detach()
  } catch {
    // The page is being destroyed either way; a failed detach must not keep it alive.
  }
}
