import { webContents } from 'electron'
import {
  BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID,
  buildBrowserAnnotationViewportBridgeScript,
  type BrowserAnnotationViewportBridgeOptions
} from '../../shared/browser-annotation-viewport-bridge'
import type { BrowserViewportOverride } from '../../shared/browser-workspace-types'
import { BROWSER_AGENT_VIEWPORT_CHANNEL } from '../../shared/browser-agent-activity-contract'
import { BrowserManagerDownloadLifecycle } from './browser-manager-download-lifecycle'
import { sendGuestCdpCommand } from './guest-cdp-command'
import { readBrowserGuestSemanticVisibility } from './browser-guest-visibility-state'
import { touchEmulationParams } from './guest-touch-emulation'
import type { BrowserDevToolsDockBounds } from '../../shared/browser-devtools-dock'

export abstract class BrowserManagerViewport extends BrowserManagerDownloadLifecycle {
  // Why: guests are isolated from Quirky's preload bridge, so main owns the devtools escape hatch after a tab→guest lookup.
  async openDevTools(
    browserTabId: string,
    inspectAt?: { x: number; y: number },
    options?: { detach?: boolean }
  ): Promise<boolean> {
    const guest = this.resolveDevToolsGuest(browserTabId)
    if (!guest) {
      return false
    }
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
    const operation = this.devToolsDock.beginOpen(
      guest,
      () =>
        this.webContentsIdByTabId.get(browserTabId) === guest.id &&
        !this.offscreenGuestIds.has(guest.id) &&
        (!renderer ||
          (this.resolveRendererForBrowserTab(browserTabId) === renderer && !renderer.isDestroyed()))
    )
    const notify = (docked: boolean): void => {
      const currentGuestId = this.webContentsIdByTabId.get(browserTabId)
      if (
        renderer &&
        !renderer.isDestroyed() &&
        (currentGuestId === undefined ||
          currentGuestId === guest.id ||
          (!docked && !this.devToolsDock.isDocked(currentGuestId)))
      ) {
        renderer.send('browser:devToolsDockChanged', { browserPageId: browserTabId, docked })
      }
    }
    try {
      let docked = false
      if (!options?.detach && renderer) {
        docked = await this.devToolsDock.open(guest, () => notify(false), operation)
        if (!operation.isCurrent()) {
          return false
        }
      }
      if (!docked && !(await this.devToolsDock.openDetached(guest, operation))) {
        return false
      }
      if (!operation.isCurrent()) {
        return false
      }
      if (docked) {
        notify(true)
      }
      if (!operation.isCurrent()) {
        return false
      }
      if (inspectAt) {
        // Open first: inspectElement alone opens Electron's own DevTools and bypasses the dock.
        guest.inspectElement(inspectAt.x, inspectAt.y)
      }
      return true
    } finally {
      operation.finish()
    }
  }

  closeDevTools(browserTabId: string): void {
    const guest = this.resolveDevToolsGuest(browserTabId)
    if (guest) {
      this.closeGuestDevTools(guest)
    }
  }

  /** Handles a managed page or its DevTools; a page of another window yields to the invoking one. */
  toggleDevToolsOfFocusedPage(
    focused: Electron.WebContents,
    window: Electron.BrowserWindow | null
  ): boolean {
    for (const [browserTabId, guestId] of this.webContentsIdByTabId) {
      const guest = webContents.fromId(guestId)
      if (!guest || guest.isDestroyed()) {
        continue
      }
      if (guest.devToolsWebContents === focused) {
        this.closeGuestDevTools(guest)
        return true
      }
      if (guest !== focused) {
        continue
      }
      if (
        window &&
        (this.resolveRendererForBrowserTab(browserTabId) !== window.webContents ||
          readBrowserGuestSemanticVisibility(guest) === false)
      ) {
        // A hidden guest can inherit root-view focus; never pass it back to native routing.
        window.webContents.toggleDevTools()
        return true
      }
      if (this.isGuestDevToolsActive(guest)) {
        this.closeGuestDevTools(guest)
      } else {
        void this.openDevTools(browserTabId)
      }
      return true
    }
    return false
  }

  isGuestDevToolsActive(guest: Electron.WebContents): boolean {
    return (
      this.devToolsDock.isOpening(guest.id) ||
      this.devToolsDock.isDocked(guest.id) ||
      guest.isDevToolsOpened()
    )
  }

  setDevToolsDockBounds(
    browserTabId: string,
    bounds: BrowserDevToolsDockBounds | null,
    snapshot: boolean
  ): Promise<string | null> {
    const guestId = this.webContentsIdByTabId.get(browserTabId)
    return guestId === undefined
      ? Promise.resolve(null)
      : this.devToolsDock.setBounds(guestId, bounds, snapshot)
  }

  private resolveDevToolsGuest(browserTabId: string): Electron.WebContents | null {
    const webContentsId = this.webContentsIdByTabId.get(browserTabId)
    if (!webContentsId) {
      return null
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      // Why: a stale guest must clear every per-tab registry entry, not just the WebContents maps.
      this.unregisterGuest(browserTabId)
      return null
    }
    // Offscreen DevTools would open on the server desktop without a route back to the client.
    return this.offscreenGuestIds.has(webContentsId) ? null : guest
  }

  /** Sizes the pane's page box to an agent's viewport as a preset does: wider pages scroll, not crop. */
  showAgentViewportInPane(guestWebContentsId: number, override: BrowserViewportOverride): void {
    const browserPageId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    const renderer = browserPageId ? this.resolveRendererForBrowserTab(browserPageId) : null
    if (!browserPageId || !renderer || renderer.isDestroyed()) {
      return
    }
    // Requested, so the wheel pans the box as for a preset; the pane's next reset clears it.
    const previous = this.viewportPresetByTabId.get(browserPageId)
    this.viewportPresetByTabId.set(browserPageId, {
      guestWebContentsId,
      requested: override,
      applied: previous?.guestWebContentsId === guestWebContentsId ? previous.applied : null
    })
    try {
      renderer.send(BROWSER_AGENT_VIEWPORT_CHANNEL, {
        browserPageId,
        width: override.width,
        height: override.height
      })
    } catch {
      // A sizing hint must not fail the command; disposed frames throw.
    }
  }

  // Why: emulate viewport via CDP; never detach the debugger here or the agent bridge's per-guest state is cleared.
  async setViewportOverride(
    browserTabId: string,
    override: BrowserViewportOverride | null
  ): Promise<boolean> {
    // Why: chain per-tab so rapid toggles don't interleave CDP commands and the last-requested override wins.
    const expectedWebContentsId = this.webContentsIdByTabId.get(browserTabId)
    if (expectedWebContentsId !== undefined) {
      // Record the request before CDP runs so host panning follows it at once. What is applied only
      // moves once Chromium accepts it. The guest id fence keeps both off a replacement guest.
      const previous = this.viewportPresetByTabId.get(browserTabId)
      this.viewportPresetByTabId.set(browserTabId, {
        guestWebContentsId: expectedWebContentsId,
        requested: override,
        applied: previous?.guestWebContentsId === expectedWebContentsId ? previous.applied : null
      })
    }
    // The renderer resizes the host before CDP completes; discard the old geometry until it
    // reports the new pane bounds so a pending preset cannot route wheel input using stale limits.
    this.viewportScrollStateByTabId.delete(browserTabId)
    const prev = this.viewportOpsByTabId.get(browserTabId) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(() => this.doSetViewportOverrideImpl(browserTabId, override, expectedWebContentsId))
    this.viewportOpsByTabId.set(browserTabId, next)
    try {
      return await next
    } finally {
      // Why: only clear if we're still the tail; a later call may have replaced the entry, and deleting would break serialization.
      if (this.viewportOpsByTabId.get(browserTabId) === next) {
        this.viewportOpsByTabId.delete(browserTabId)
      }
    }
  }

  async setAnnotationViewportBridge(
    browserTabId: string,
    options: BrowserAnnotationViewportBridgeOptions,
    resolveGuest: () => Electron.WebContents | null
  ): Promise<boolean> {
    let pending = this.annotationViewportBridgeOpsByTabId.get(browserTabId)
    if (!pending) {
      pending = { tail: Promise.resolve(), latestByToken: new Map() }
      this.annotationViewportBridgeOpsByTabId.set(browserTabId, pending)
    }
    const queue = pending
    const next = queue.tail
      .catch(() => {})
      .then(() => {
        // A disable supersedes updates from its own viewer, not a new owner's enable.
        if (
          this.annotationViewportBridgeOpsByTabId.get(browserTabId) !== queue ||
          queue.latestByToken.get(options.token) !== next ||
          (options.enabled && queue.latestEnable !== next)
        ) {
          return false
        }
        return this.doSetAnnotationViewportBridgeImpl(options, resolveGuest)
      })
    queue.tail = next
    queue.latestByToken.set(options.token, next)
    if (options.enabled) {
      queue.latestEnable = next
    }
    try {
      return await next
    } finally {
      if (queue.latestByToken.get(options.token) === next) {
        queue.latestByToken.delete(options.token)
      }
      if (
        queue.tail === next &&
        this.annotationViewportBridgeOpsByTabId.get(browserTabId) === queue
      ) {
        this.annotationViewportBridgeOpsByTabId.delete(browserTabId)
      }
    }
  }

  // Why the caller resolves the guest: the same bridge serves browsing pages and workspace
  // documents, which live in different halves of the page registry.
  // Why a resolver and not the guest itself: this op may have waited behind another one, and a
  // cross-process navigation meanwhile swaps the tab's contents without destroying the old one —
  // injecting into the guest the request named would bridge a page nobody is looking at.
  // Why no tab id: with teardown gone this reaches only the guest the resolver hands back, and
  // taking an id it cannot act on would invite the next reader to act on it.
  protected async doSetAnnotationViewportBridgeImpl(
    options: BrowserAnnotationViewportBridgeOptions,
    resolveGuest: () => Electron.WebContents | null
  ): Promise<boolean> {
    // Why no teardown here: the resolver already unregisters a page whose guest died, and the only
    // case it uniquely leaves is an ownership mismatch on a healthy page — where tearing down would
    // cancel that page's in-flight downloads and grabs over a request that was merely misaddressed.
    const guest = resolveGuest()
    if (!guest || guest.isDestroyed()) {
      return false
    }

    try {
      // Why: run the scroll bridge in an isolated world so page scripts can't read the per-tab token or tamper with it.
      await guest.executeJavaScriptInIsolatedWorld(
        BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID,
        [{ code: buildBrowserAnnotationViewportBridgeScript(options) }],
        false
      )
      return true
    } catch {
      return false
    }
  }

  protected async doSetViewportOverrideImpl(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    expectedWebContentsId: number | undefined
  ): Promise<boolean> {
    const webContentsId = this.webContentsIdByTabId.get(browserTabId)
    if (!webContentsId || webContentsId !== expectedWebContentsId) {
      return false
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      // Why: a stale guest must clear every per-tab registry entry, not just the WebContents maps.
      this.unregisterGuest(browserTabId)
      return false
    }

    try {
      if (!override && !guest.debugger.isAttached()) {
        const identityApplied = await this.retargetTabIdentity(
          guest,
          this.resolveTabNavigationUrl(guest)
        )
        if (this.webContentsIdByTabId.get(browserTabId) !== webContentsId || guest.isDestroyed()) {
          return false
        }
        // A default viewport does not need a debugger unless the page identity needs CDP.
        if (identityApplied && !guest.debugger.isAttached()) {
          return true
        }
      }
      if (!guest.debugger.isAttached()) {
        guest.debugger.attach('1.3')
      }
    } catch (err) {
      // Why: attach throws if DevTools is open on the guest; log context so this failure mode is diagnosable.
      console.warn('[browser-manager] setViewportOverride: failed to attach debugger', {
        browserTabId,
        webContentsId,
        error: err instanceof Error ? err.message : String(err)
      })
      return false
    }

    const dbg = guest.debugger
    const metricsApplied = await this.runViewportEmulationStep(
      browserTabId,
      'device metrics',
      () =>
        override
          ? sendGuestCdpCommand(guest, 'Emulation.setDeviceMetricsOverride', {
              width: override.width,
              height: override.height,
              deviceScaleFactor: override.deviceScaleFactor,
              mobile: override.mobile
            })
          : sendGuestCdpCommand(guest, 'Emulation.clearDeviceMetricsOverride', {})
    )
    // Why record before any further await: a debugger detach clears the metrics, and its handler
    // must land after this write, not be overwritten by it.
    if (metricsApplied) {
      this.recordAppliedViewportOverride(browserTabId, webContentsId, override)
    }
    const touchApplied = await this.runViewportEmulationStep(browserTabId, 'touch emulation', () =>
      dbg.sendCommand(
        'Emulation.setTouchEmulationEnabled',
        touchEmulationParams(override?.mobile === true)
      )
    )
    if (this.webContentsIdByTabId.get(browserTabId) !== webContentsId) {
      return false
    }
    // Why: identity follows the device metrics Chromium actually holds, not the request, so a failed
    // metrics write never pairs a phone identity with a desktop viewport, or the reverse.
    const identityApplied = await this.runViewportEmulationStep(browserTabId, 'identity', () =>
      this.retargetTabIdentity(guest, this.resolveTabNavigationUrl(guest))
    )
    return (
      metricsApplied &&
      touchApplied &&
      identityApplied &&
      this.webContentsIdByTabId.get(browserTabId) === webContentsId
    )
  }

  private async runViewportEmulationStep(
    browserTabId: string,
    step: string,
    send: () => Promise<unknown>
  ): Promise<boolean> {
    try {
      // A step that reports its own failure resolves false rather than throwing.
      return (await send()) !== false
    } catch (error) {
      console.warn(`[browser-manager] setViewportOverride: ${step} failed`, {
        browserTabId,
        error: error instanceof Error ? error.message : String(error)
      })
      return false
    }
  }
}
