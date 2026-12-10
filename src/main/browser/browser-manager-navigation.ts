import { webContents } from 'electron'
import type { BrowserViewportOverride } from '../../shared/browser-workspace-types'
import { openPopupWithOriginBar, type PopupChildWindowOptions } from './popup-origin-bar-window'
import {
  getBrowserProcessUserAgentIdentity,
  isBrowserProcessUserAgentInitialized
} from './browser-process-user-agent'
import type { BrowserSessionRequestUserAgentResolver } from './browser-session-ua'
import { setBrowserGuestUserAgentDemand } from './browser-session-ua-demand'
import { watchBrowserPopupSiteFrameRemoval } from './browser-guest-frame-user-agent-demand'
import { teamsRequestUserAgent } from './browser-site-user-agent'
import {
  distinctSiteTabIdentities,
  resolveBrowserTabIdentity,
  type BrowserTabIdentity
} from './browser-tab-identity'
import {
  safeOrigin,
  type CdpUserAgentOverride,
  type CdpUserAgentOverrideOperation,
  type CdpUserAgentOverrideState
} from './browser-manager-types'
import { BrowserManagerVisibility } from './browser-manager-visibility'
import { isBlankBrowserPopupUrl } from './browser-popup-new-tab-intent'
import { urlWithoutHash } from '../../shared/browser-url-hash'
import { installBrowserJavaScriptDialogs } from './browser-javascript-dialogs'
import { takeBrowserViewerInputCredit } from './browser-page-input-credit'
import { browserPopupPageId } from './browser-popup-page-id'

export abstract class BrowserManagerNavigation extends BrowserManagerVisibility {
  resolveBrowserGuestRequestUserAgent(
    request: Parameters<BrowserSessionRequestUserAgentResolver>[0]
  ): BrowserTabIdentity {
    const processIdentity = getBrowserProcessUserAgentIdentity()
    const pendingNavigation =
      request.webContentsId === undefined
        ? undefined
        : this.pendingNavigationByGuestId.get(request.webContentsId)
    const standingOverride =
      request.webContentsId === undefined
        ? undefined
        : this.standingCdpUserAgentOverride(request.webContentsId)
    // A request carrying a site's pinned UA comes from that site's tab, e.g. a sign-in subresource.
    for (const site of distinctSiteTabIdentities(processIdentity.userAgent)) {
      const siteUserAgent = site.identity.userAgent
      const navigationStaysOnSite =
        !pendingNavigation || site.matchesUrl(pendingNavigation.currentUrl)
      if (request.currentUserAgent === siteUserAgent && navigationStaysOnSite) {
        return site.identity
      }
      if (
        !standingOverride &&
        request.effectiveUserAgent === siteUserAgent &&
        navigationStaysOnSite
      ) {
        return site.identity
      }
      if (standingOverride?.userAgent === siteUserAgent) {
        return site.identity
      }
    }
    // Shared and service worker requests carry no webContentsId, and resolving a session-wide mobile
    // intent for one put the mobile UA on the wire for a context whose own navigator.userAgent is
    // desktop-clean — and for every tab sharing the session. One context, one identity: those workers
    // stay on the session identity, while emulation reaches documents and the emulated tab's dedicated
    // workers, which carry the owning webContentsId.
    // Why the standing override and not the requested preset: the wire must match what the document
    // presents, and a preset whose CDP write never landed (no debugger, a failed write) presents none.
    return resolveBrowserTabIdentity({
      url: request.url,
      mobile: standingOverride?.userAgentMetadata?.mobile === true,
      processIdentity
    })
  }

  // Why: gate on the DIRECT page id, not ownerTabId — a popup has no device-metrics override of its
  // own, so inheriting the owner tab's preset would pair a mobile UA with a desktop viewport.
  protected hasMobileViewportApplied(guestWebContentsId: number): boolean {
    const browserPageId = this.tabIdByWebContentsId.get(guestWebContentsId)
    const preset = browserPageId ? this.viewportPresetByTabId.get(browserPageId) : undefined
    return preset?.guestWebContentsId === guestWebContentsId && preset.applied?.mobile === true
  }

  /**
   * The only writer of the WebContents UA. Chromium cancels a redirect, and reloads a loading
   * document, when that UA changes at any other moment; a cross-document did-start-navigation is
   * the one point where it lands on the new document alone. Call it synchronously from that event.
   */
  protected presentTabIdentityAtNavigationStart(
    guest: Electron.WebContents,
    url: string,
    sameDocument: boolean
  ): Promise<boolean> {
    const identity = this.resolveGuestTabIdentity(guest, url)
    this.noteUserAgentDemand(guest, url, identity)
    // The WebContents UA carries no mobile identity: that needs metadata only CDP can send.
    const webContentsUserAgent =
      identity.kind === 'site' ? identity.userAgent : getBrowserProcessUserAgentIdentity().userAgent
    let presentedByWebContents = guest.getUserAgent()
    if (!sameDocument && presentedByWebContents !== webContentsUserAgent) {
      guest.setUserAgent(webContentsUserAgent)
      presentedByWebContents = webContentsUserAgent
    }
    return this.writeTabIdentityOverride(guest, identity, presentedByWebContents)
  }

  /** Every other identity change (redirects, failed loads, preset changes) goes over CDP only. */
  protected retargetTabIdentity(guest: Electron.WebContents, url: string): Promise<boolean> {
    const identity = this.resolveGuestTabIdentity(guest, url)
    this.noteUserAgentDemand(guest, url, identity)
    return this.writeTabIdentityOverride(guest, identity, guest.getUserAgent())
  }

  private noteUserAgentDemand(
    guest: Electron.WebContents,
    url: string,
    identity: BrowserTabIdentity
  ): void {
    const { mode, userAgent } = getBrowserProcessUserAgentIdentity()
    if (mode !== 'native') {
      return
    }
    const confirmed = this.cdpUserAgentOverrideStateByGuestId.get(guest.id)?.confirmed?.override
      .userAgent
    // A redirect may need the hook to correct the previous page's UA until Chromium clears it.
    if (
      guest.getUserAgent() !== userAgent ||
      (confirmed && confirmed !== userAgent) ||
      this.standingCdpUserAgentOverride(guest.id)?.userAgentMetadata?.mobile
    ) {
      setBrowserGuestUserAgentDemand(guest, 'page', true)
      return
    }
    const committedUrl = guest.getURL()
    setBrowserGuestUserAgentDemand(
      guest,
      'page',
      this.requiresUserAgentRewrite(url, identity, userAgent) ||
        (committedUrl !== url &&
          this.requiresUserAgentRewrite(
            committedUrl,
            this.resolveGuestTabIdentity(guest, committedUrl),
            userAgent
          ))
    )
  }

  private requiresUserAgentRewrite(
    url: string,
    identity: BrowserTabIdentity,
    processUserAgent: string
  ): boolean {
    return (
      identity.kind === 'mobile' ||
      identity.userAgent !== processUserAgent ||
      teamsRequestUserAgent(url, processUserAgent) !== processUserAgent
    )
  }

  private refreshUserAgentDemand(guest: Electron.WebContents): void {
    if (
      !guest.isDestroyed() &&
      this.policyAttachedGuestIds.has(guest.id) &&
      isBrowserProcessUserAgentInitialized() &&
      getBrowserProcessUserAgentIdentity().mode === 'native'
    ) {
      const url = this.getInFlightNavigationUrl(guest) ?? guest.getURL()
      this.noteUserAgentDemand(guest, url, this.resolveGuestTabIdentity(guest, url))
    }
  }

  protected override recordAppliedViewportOverride(
    browserTabId: string,
    guestWebContentsId: number,
    applied: BrowserViewportOverride | null
  ): void {
    super.recordAppliedViewportOverride(browserTabId, guestWebContentsId, applied)
    const guest = webContents.fromId(guestWebContentsId)
    if (guest) {
      this.refreshUserAgentDemand(guest)
    }
  }

  protected settleUserAgentDemand(guest: Electron.WebContents): void {
    this.refreshUserAgentDemand(guest)
  }

  private resolveGuestTabIdentity(guest: Electron.WebContents, url: string): BrowserTabIdentity {
    return resolveBrowserTabIdentity({
      url,
      mobile: this.hasMobileViewportApplied(guest.id),
      processIdentity: getBrowserProcessUserAgentIdentity()
    })
  }

  // Why clear rather than restate: any override without userAgentMetadata makes Chromium drop
  // navigator.userAgentData and every sec-ch-ua header, so it stands only when the WebContents UA
  // cannot present the identity itself.
  private writeTabIdentityOverride(
    guest: Electron.WebContents,
    identity: BrowserTabIdentity,
    presentedByWebContents: string
  ): Promise<boolean> {
    const override: CdpUserAgentOverride =
      identity.kind === 'mobile'
        ? { userAgent: identity.userAgent, userAgentMetadata: identity.userAgentMetadata }
        : presentedByWebContents === identity.userAgent
          ? { userAgent: '' }
          : // Only reachable before a navigation start can rewrite the WebContents UA (a redirect
            // off the auth host, a failed load); the next cross-document navigation clears it.
            { userAgent: identity.userAgent }
    if (override.userAgent === '' && !this.standingCdpUserAgentOverride(guest.id)) {
      return Promise.resolve(true)
    }
    // Why: with no debugger there is no way to retarget the identity without cancelling a redirect.
    // A stale navigator.userAgent is recoverable; a dead navigation is not. The wire UA never
    // depended on this write: the session request hook rewrites User-Agent on its own.
    return this.writeCdpUserAgentOverride(guest, override)
  }

  /** The override Chromium holds or is about to hold; undefined when none stands. */
  protected standingCdpUserAgentOverride(guestId: number): CdpUserAgentOverride | undefined {
    const state = this.cdpUserAgentOverrideStateByGuestId.get(guestId)
    const latestPending = state?.pending.at(-1)
    const current =
      latestPending && latestPending.sequence > (state?.confirmed?.sequence ?? -1)
        ? latestPending
        : state?.confirmed
    return current && current.override.userAgent !== '' ? current.override : undefined
  }

  protected canOverrideUserAgentOverCdp(guest: Electron.WebContents): boolean {
    try {
      return !guest.isDestroyed() && guest.debugger.isAttached()
    } catch {
      return false
    }
  }

  // Why no queue: debugger.sendCommand dispatches in call order over one channel, so the later-issued
  // write wins. The sequence only keeps a failed or superseded write from being recorded as standing.
  protected writeCdpUserAgentOverride(
    guest: Electron.WebContents,
    override: CdpUserAgentOverride
  ): Promise<boolean> {
    if (!this.canOverrideUserAgentOverCdp(guest)) {
      return Promise.resolve(false)
    }
    const state = this.cdpUserAgentOverrideStateByGuestId.get(guest.id) ?? {
      confirmed: null,
      nextSequence: 0,
      pending: []
    }
    const operation = { sequence: ++state.nextSequence, override }
    state.pending.push(operation)
    this.cdpUserAgentOverrideStateByGuestId.set(guest.id, state)
    return guest.debugger.sendCommand('Emulation.setUserAgentOverride', override).then(
      () => {
        const applied = this.settleCdpUserAgentOverride(guest.id, state, operation, true)
        if (applied && override.userAgent === '') {
          this.refreshUserAgentDemand(guest)
        }
        return applied
      },
      (error: unknown) => {
        this.settleCdpUserAgentOverride(guest.id, state, operation, false)
        console.warn('[browser-manager] failed to write the tab user agent override', {
          guestWebContentsId: guest.id,
          error: error instanceof Error ? error.message : String(error)
        })
        return false
      }
    )
  }

  protected settleCdpUserAgentOverride(
    guestId: number,
    state: CdpUserAgentOverrideState,
    operation: CdpUserAgentOverrideOperation,
    succeeded: boolean
  ): boolean {
    if (this.cdpUserAgentOverrideStateByGuestId.get(guestId) !== state) {
      return false
    }
    if (succeeded && (state.confirmed?.sequence ?? -1) < operation.sequence) {
      state.confirmed = operation
    }
    const pendingIndex = state.pending.indexOf(operation)
    if (pendingIndex !== -1) {
      state.pending.splice(pendingIndex, 1)
    }
    if (
      (state.confirmed === null || state.confirmed.override.userAgent === '') &&
      state.pending.length === 0
    ) {
      this.cdpUserAgentOverrideStateByGuestId.delete(guestId)
    }
    return succeeded
  }

  protected startPendingNavigation(guestId: number, url: string, startedByOwnPage: boolean): void {
    const pending = this.pendingNavigationByGuestId.get(guestId)
    this.pendingNavigationByGuestId.set(guestId, {
      currentUrl: url,
      supersededUrls: pending ? [...pending.supersededUrls, pending.currentUrl] : [],
      startedByOwnPage
    })
  }

  protected updatePendingNavigationForRedirect(
    guestId: number,
    url: string,
    startedByOwnPage: boolean
  ): void {
    const pending = this.pendingNavigationByGuestId.get(guestId)
    if (!pending) {
      this.pendingNavigationByGuestId.set(guestId, {
        currentUrl: url,
        supersededUrls: [],
        startedByOwnPage
      })
      return
    }
    pending.currentUrl = url
  }

  /** Whether a popup that has only held blank pages has a pending, not self-started load of url. */
  isPopupInitialNavigationTo(guest: Electron.WebContents, url: string): boolean {
    const pending = this.pendingNavigationByGuestId.get(guest.id)
    return Boolean(
      pending &&
      !pending.startedByOwnPage &&
      pending.supersededUrls.every(isBlankBrowserPopupUrl) &&
      // A tab is its own owner root; an unowned guest is no popup.
      (this.resolvePopupOwnerContext(guest.id)?.rootGuestWebContentsId ?? guest.id) !== guest.id &&
      // A View link's #toolbar=0 may not survive into the download's URL chain.
      urlWithoutHash(pending.currentUrl) === urlWithoutHash(url) &&
      guest.navigationHistory.getAllEntries().every((entry) => isBlankBrowserPopupUrl(entry.url))
    )
  }

  protected failPendingNavigation(guestId: number, failedUrl: string): boolean {
    const pending = this.pendingNavigationByGuestId.get(guestId)
    if (!pending) {
      return false
    }
    const supersededIndex = pending.supersededUrls.indexOf(failedUrl)
    if (supersededIndex !== -1) {
      pending.supersededUrls.splice(supersededIndex, 1)
      return false
    }
    if (pending.currentUrl !== failedUrl) {
      return false
    }
    this.pendingNavigationByGuestId.delete(guestId)
    return true
  }

  /** A same-document or abandoned start stays recorded, so only a loading main frame counts. */
  getInFlightNavigationUrl(guest: Electron.WebContents): string | null {
    return guest.isLoadingMainFrame()
      ? (this.pendingNavigationByGuestId.get(guest.id)?.currentUrl ?? null)
      : null
  }

  // Why: webContents.getURL() reports the last COMMITTED url, so mid-navigation it names the host
  // the tab is leaving, not the one it is entering. Every UA writer must resolve the host through
  // here or two writers racing the same navigation will pick opposite identities.
  protected resolveTabNavigationUrl(guest: Electron.WebContents): string {
    return this.pendingNavigationByGuestId.get(guest.id)?.currentUrl ?? guest.getURL()
  }

  /** Route guests own their own popup handler, so their denials arrive here instead. */
  reportRouteGuestPopupBlocked(input: { openerWebContentsId: number; url: string }): void {
    this.forwardOrQueuePopupEvent(input.openerWebContentsId, {
      origin: safeOrigin(input.url),
      action: 'blocked'
    })
  }

  protected attachPopupGuestPolicies(
    opener: Electron.WebContents,
    child: Electron.WebContents,
    requireOwner = false
  ): boolean {
    const owner = this.resolvePopupOwnerContext(opener.id)
    if (requireOwner && !owner) {
      return false
    }
    const fresh = !this.policyAttachedGuestIds.has(child.id)
    this.attachGuestPolicies(child, owner)
    this.inheritAgentLead(opener.id, child.id)
    if (fresh) {
      if (owner && this.offscreenGuestIds.has(owner.rootGuestWebContentsId)) {
        this.registerOffscreenPopup(opener, child, owner.browserTabId)
      }
      watchBrowserPopupSiteFrameRemoval(child)
    }
    return owner !== null
  }

  private registerOffscreenPopup(
    opener: Electron.WebContents,
    child: Electron.WebContents,
    openerPageId: string
  ): void {
    const worktreeId = this.worktreeIdByTabId.get(openerPageId)
    if (!worktreeId) {
      return
    }
    installBrowserJavaScriptDialogs(child, () => null)
    child.once('destroyed', () => this.notifyWorktreeBrowserGuestStateChanged(worktreeId))
    this.notifyWorktreeBrowserGuestStateChanged(worktreeId)
    const deviceId = takeBrowserViewerInputCredit(opener)
    if (deviceId) {
      this.offscreenTabActions?.showPopup(worktreeId, browserPopupPageId(child.id), deviceId)
    }
  }

  protected createPopupChildWindowWithOriginBar(
    openerGuest: Electron.WebContents,
    targetUrl: string,
    options: PopupChildWindowOptions
  ): Electron.WebContents {
    const popup = openPopupWithOriginBar(options, targetUrl, (contents) => {
      if (openerGuest.isDestroyed() || contents.session !== openerGuest.session) {
        return false
      }
      return this.attachPopupGuestPolicies(openerGuest, contents, true)
    })
    const opened = Boolean(options.webContents || options.nativeWindow || options.loadInitialUrl)
    this.forwardOrQueuePopupEvent(openerGuest.id, {
      origin: safeOrigin(targetUrl),
      action: opened ? 'opened-in-quirky' : 'blocked'
    })
    const ownerTabId = this.resolveBrowserTabIdForGuestWebContentsId(openerGuest.id)
    if (opened && ownerTabId) {
      this.pageEvents.emit(ownerTabId, {
        kind: 'popup',
        action: 'window',
        origin: safeOrigin(targetUrl)
      })
    }
    // Why: match Electron's child-window lifecycle so closing the owning tab doesn't orphan session-bearing popups.
    const closePopupWithOpener = (): void => popup.close()
    openerGuest.once('destroyed', closePopupWithOpener)
    popup.onClosed(() => {
      if (!openerGuest.isDestroyed()) {
        openerGuest.off('destroyed', closePopupWithOpener)
      }
    })
    return popup.contentWebContents
  }
}
