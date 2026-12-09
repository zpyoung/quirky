import {
  normalizeBrowserNavigationUrl,
  toSecureCertificateEndpoint
} from '../../shared/browser-url'
import { isChromiumInternalErrorUrl, isStartedByOwnPage } from './browser-manager-types'
import {
  BrowserManagerGuestPopupPolicy,
  isLocalFileLinkFromLocalPage
} from './browser-manager-guest-popup-policy'
import { allowPageUnload } from './browser-guest-unload-policy'
import { initiatingFrameUrl } from './browser-external-app-launch'
import {
  browserNavigationLeavesFaviconOrigin,
  pickDisplayableFaviconUrl,
  remoteTabFaviconUrl
} from '../../shared/browser-favicon-url'
import {
  clearBrowserGuestSubframeUserAgentDemand,
  installBrowserGuestSubframeUserAgentTracking,
  noteBrowserGuestSubframeNavigation
} from './browser-guest-frame-user-agent-demand'
import { clearBrowserGuestUserAgentDemand } from './browser-session-ua-demand'
import {
  clearBrowserGuestFormData,
  preserveBrowserGuestFormData
} from './browser-guest-discard-protection'

export abstract class BrowserManagerGuestNavigationPolicy extends BrowserManagerGuestPopupPolicy {
  protected installGuestNavigationPolicy(guest: Electron.WebContents): () => void {
    const navigationGuard = (
      event: Electron.Event<{ initiator?: Electron.WebFrameMain | null }>,
      url: string
    ): boolean => {
      // Why: Turnstile loads challenge resources via blob:; blocking them trips error 600010. Allow only http(s) blobs, not opaque ones.
      if (url.startsWith('blob:https://') || url.startsWith('blob:http://')) {
        return true
      }
      // Why: initial file:// attach is allowed for user-opened previews, but block web → file:// navs and redirects so remote pages can't probe the FS.
      if (url.startsWith('file:')) {
        event.preventDefault()
        return false
      }
      if (!normalizeBrowserNavigationUrl(url)) {
        // Why: will-attach-webview only validates the initial src; keep enforcing the allowlist on later navs.
        event.preventDefault()
        this.requestExternalAppLaunch(guest, url, () => initiatingFrameUrl(event.initiator))
        return false
      }
      return true
    }

    const willNavigateHandler = (event: Electron.Event, url: string): void => {
      // Why: a local page's own links (e.g. relative <a href>) stay file:// → file://, as in Chrome;
      // web pages still can't navigate into the filesystem.
      if (isLocalFileLinkFromLocalPage(guest, url)) {
        return
      }
      navigationGuard(event, url)
    }

    const willRedirectHandler = (
      event: Electron.Event<Electron.WebContentsWillRedirectEventParams>,
      url: string,
      _isInPlace: boolean,
      isMainFrame: boolean
    ): void => {
      if (!navigationGuard(event, url) || isChromiumInternalErrorUrl(url)) {
        return
      }
      if (!isMainFrame) {
        noteBrowserGuestSubframeNavigation(guest, url, event.frame)
        return
      }
      this.updatePendingNavigationForRedirect(
        guest.id,
        url,
        isStartedByOwnPage(guest, event.initiator)
      )
      void this.retargetTabIdentity(guest, url)
    }

    const didFailLoadHandler = (
      _event: Electron.Event,
      errorCode: number,
      errorDescription: string,
      validatedURL: string,
      isMainFrame: boolean
    ): void => {
      if (!isMainFrame) {
        return
      }
      // Why: a nav that never committed must not leave its target standing as the tab's host.
      const failedNavigationWasCurrent = this.failPendingNavigation(guest.id, validatedURL)
      if (failedNavigationWasCurrent) {
        // Restore the identity of the document that remains (usually the failed URL's error page).
        void this.retargetTabIdentity(guest, guest.getURL())
      }
      const browserPageId = this.tabIdByWebContentsId.get(guest.id)
      const certificateFailure = browserPageId
        ? this.certificateTrustController?.getFailure(browserPageId)
        : null
      if (
        certificateFailure &&
        toSecureCertificateEndpoint(validatedURL || guest.getURL()) ===
          toSecureCertificateEndpoint(certificateFailure.origin)
      ) {
        // Why: this cancellation carries the existing cert warning; don't overwrite it with ERR_ABORTED copy.
        return
      }
      if (errorCode === -3) {
        // Why: an aborted nav never committed; restore the error did-start-navigation cleared so it isn't lost.
        const clearedError = this.clearedLoadErrorsByGuestId.get(guest.id)
        if (clearedError !== undefined) {
          this.clearedLoadErrorsByGuestId.delete(guest.id)
          this.loadErrorsByGuestId.set(guest.id, clearedError)
          this.forwardOrQueueGuestLoadFailure(guest.id, clearedError)
          this.notifyBrowserGuestStateChanged(guest.id)
        }
        return
      }
      this.clearedLoadErrorsByGuestId.delete(guest.id)
      const loadError = this.buildLoadError(
        errorCode,
        errorDescription || 'This site could not be reached.',
        validatedURL || guest.getURL() || 'about:blank'
      )
      this.loadErrorsByGuestId.set(guest.id, loadError)
      this.forwardOrQueueGuestLoadFailure(guest.id, loadError)
      this.notifyBrowserGuestStateChanged(guest.id)
    }

    const didStartNavigationHandler = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      url: string,
      isInPlace: boolean,
      isMainFrame: boolean
    ): void => {
      if (!isMainFrame) {
        if (!isInPlace) {
          noteBrowserGuestSubframeNavigation(guest, url, event.frame)
        }
        return
      }
      if (isChromiumInternalErrorUrl(url)) {
        return
      }
      if (isInPlace) {
        preserveBrowserGuestFormData(guest)
      }
      // Why: a load that fails on the new origin never commits to clear the old site's icon.
      if (!isInPlace && browserNavigationLeavesFaviconOrigin(guest.getURL(), url)) {
        this.remoteTabFaviconUrlByGuestId.delete(guest.id)
      }
      // Why: getURL() still reports the previous committed URL until this navigation commits, so
      // every UA writer must read the in-flight target or they disagree about the tab's host.
      this.startPendingNavigation(guest.id, url, isStartedByOwnPage(guest, event.initiator))
      void this.presentTabIdentityAtNavigationStart(guest, url, isInPlace)
      this.certificateTrustController?.onMainFrameNavigationStarted(guest.id)
      // Why: a pre-registration failure belongs only to its own nav; a replacement nav must not replay it.
      this.pendingLoadFailuresByGuestId.delete(guest.id)
      const activeError = this.loadErrorsByGuestId.get(guest.id)
      if (activeError === undefined) {
        // Why: no error to hide; drop any stale stash so a later abort can't resurrect an old failure.
        this.clearedLoadErrorsByGuestId.delete(guest.id)
        return
      }
      this.clearedLoadErrorsByGuestId.set(guest.id, activeError)
      this.loadErrorsByGuestId.delete(guest.id)
      this.notifyBrowserGuestStateChanged(guest.id)
    }

    let publishedUrl: string | null = null

    const didNavigateHandler = (_event: Electron.Event, url: string): void => {
      // A redirect can still land on another origin.
      if (browserNavigationLeavesFaviconOrigin(publishedUrl, url)) {
        this.remoteTabFaviconUrlByGuestId.delete(guest.id)
      }
      publishedUrl = guest.getURL()
      // Why: once committed, getURL() reports this url, so the pending target is redundant.
      this.pendingNavigationByGuestId.delete(guest.id)
      this.settleUserAgentDemand(guest)
      clearBrowserGuestSubframeUserAgentDemand(guest)
      clearBrowserGuestFormData(guest)
      // Why: a committed nav makes the did-start-navigation stash obsolete; drop it so a later ERR_ABORTED can't restore an error over it.
      this.clearedLoadErrorsByGuestId.delete(guest.id)
      this.certificateTrustController?.onMainFrameNavigationCommitted(guest.id, url)
      this.siteDisplayController?.onMainFrameNavigationCommitted(guest.id)
      // Why: an offscreen page has no renderer to publish its row, so this commit is the only
      // moment paired clients can learn the new url — every failure path above already announces.
      this.notifyBrowserGuestStateChanged(guest.id)
    }

    const didNavigateInPageHandler = (
      _event: Electron.Event,
      url: string,
      isMainFrame: boolean
    ): void => {
      if (isMainFrame && url !== publishedUrl) {
        publishedUrl = url
        this.notifyBrowserGuestStateChanged(guest.id)
      }
    }

    // Why: renderer webviews keep their own icon. An offscreen page's icon arriving publishes; later
    // swaps (animated or status icons) ride the page's next publish instead of one per frame.
    const faviconUpdatedHandler = (_event: Electron.Event, favicons: string[]): void => {
      if (!this.offscreenGuestIds.has(guest.id)) {
        return
      }
      const next = remoteTabFaviconUrl(pickDisplayableFaviconUrl(favicons))
      const hadIcon = this.remoteTabFaviconUrlByGuestId.has(guest.id)
      if (next) {
        this.remoteTabFaviconUrlByGuestId.set(guest.id, next)
      } else {
        this.remoteTabFaviconUrlByGuestId.delete(guest.id)
      }
      if (next && !hadIcon) {
        this.notifyBrowserGuestStateChanged(guest.id)
      }
    }

    // Offscreen pages have no renderer; titles parse after commit and loads finish later.
    const offscreenStateChangedHandler = (): void => {
      if (this.offscreenGuestIds.has(guest.id)) {
        this.offscreenGuestStateNotices.schedule(String(guest.id))
      }
    }

    guest.on('will-navigate', willNavigateHandler)
    guest.on('will-redirect', willRedirectHandler)
    guest.on('did-start-navigation', didStartNavigationHandler)
    guest.on('did-navigate', didNavigateHandler)
    guest.on('did-navigate-in-page', didNavigateInPageHandler)
    guest.on('page-favicon-updated', faviconUpdatedHandler)
    guest.on('page-title-updated', offscreenStateChangedHandler)
    guest.on('did-start-loading', offscreenStateChangedHandler)
    guest.on('did-stop-loading', offscreenStateChangedHandler)
    guest.on('did-fail-load', didFailLoadHandler)
    guest.on('will-prevent-unload', allowPageUnload)
    const disposeSubframeTracking = installBrowserGuestSubframeUserAgentTracking(guest)
    const handleDestroyed = (): void => {
      const browserTabId = this.tabIdByWebContentsId.get(guest.id)
      // A destroyed primary guest also owns per-page callbacks that capture its WebContents.
      if (browserTabId && this.webContentsIdByTabId.get(browserTabId) === guest.id) {
        this.unregisterGuest(browserTabId, 'guest-destroyed')
        return
      }
      this.cleanupGuestPolicyAttachment(guest.id)
    }
    guest.on('destroyed', handleDestroyed)

    return () => {
      disposeSubframeTracking()
      clearBrowserGuestUserAgentDemand(guest)
      clearBrowserGuestFormData(guest)
      try {
        guest.off('destroyed', handleDestroyed)
      } catch {
        // guest may already be destroyed
      }
      if (!guest.isDestroyed()) {
        guest.off('will-navigate', willNavigateHandler)
        guest.off('will-redirect', willRedirectHandler)
        guest.off('did-start-navigation', didStartNavigationHandler)
        guest.off('did-navigate', didNavigateHandler)
        guest.off('did-navigate-in-page', didNavigateInPageHandler)
        guest.off('page-favicon-updated', faviconUpdatedHandler)
        guest.off('page-title-updated', offscreenStateChangedHandler)
        guest.off('did-start-loading', offscreenStateChangedHandler)
        guest.off('did-stop-loading', offscreenStateChangedHandler)
        guest.off('did-fail-load', didFailLoadHandler)
        guest.off('will-prevent-unload', allowPageUnload)
      }
    }
  }
}
