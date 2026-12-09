import { normalizeExternalBrowserUrl } from '../../shared/browser-url'
import {
  trackBrowserGuestInputGesture,
  type ObservedBrowserGuestGesture
} from './browser-guest-input-gesture'
import {
  isNewBrowserTabPopupIntent,
  isBrowserTabPopupRequest,
  isSystemBrowserChordPopupRequest,
  normalizeBrowserPopupUrl,
  waitsForPopupOpener,
  type NewBrowserTabPopupRequest
} from './browser-popup-new-tab-intent'
import { openPopupInSystemBrowser } from './browser-popup-system-browser'
import { SAFE_POPUP_WINDOW_OPTIONS, safeOrigin } from './browser-manager-types'
import type { PopupChildWindowOptions } from './popup-origin-bar-window'
import { discardPopupChildWindow, popupChildOpener } from './browser-popup-child-replacement'
import { BrowserManagerNavigation } from './browser-manager-navigation'
import { allowNativeBrowserPopup, isNativeBrowserPopupRequest } from './browser-popup-native-window'
import { isBrowserRouteGuestPopup } from './browser-route-guest-popup-ownership'
import { requestBrowserExternalAppLaunch } from './browser-external-app-launch'

export abstract class BrowserManagerGuestPopupPolicy extends BrowserManagerNavigation {
  protected installGuestPopupPolicy(guest: Electron.WebContents): () => void {
    // Why: a fresh input marks a click, which bypasses the page-initiated tab budget.
    const gesture = trackBrowserGuestInputGesture(guest, undefined, {
      onActivatingInput: (byAgent) => {
        if (!byAgent) {
          this.releaseAgentLead(guest.id)
        }
      },
      isAgentCommandShownHere: (id) => this.isAgentCommandShownHere(id)
    })
    const handleDidCreateWindow = (window: Electron.BrowserWindow): void => {
      // Why: popup descendants inherit the opener's owner context but must not replace its primary registration.
      if (!isBrowserRouteGuestPopup(window.webContents.id)) {
        this.attachPopupGuestPolicies(guest, window.webContents)
      }
    }
    guest.on('did-create-window', handleDidCreateWindow)
    guest.setWindowOpenHandler(({ url, frameName, disposition, postBody, features, referrer }) => {
      // Why: as in Chrome, every open spends the click, so a popup's click cannot fund a later tab.
      const systemBrowserChord = gesture.takeSystemBrowserChord()
      const observed = gesture.consume()
      const initiatedByDesktopUser = observed?.byAgent === false
      const request = { url, frameName, disposition, postBody }
      const ownerContext = this.resolvePopupOwnerContext(guest.id)
      const browserTabId = ownerContext?.browserTabId ?? null
      const externalUrl = normalizeExternalBrowserUrl(url)
      const openExternal = (targetUrl: string): void => {
        openPopupInSystemBrowser(targetUrl, (origin) =>
          this.forwardOrQueuePopupEvent(guest.id, { origin, action: 'opened-external' })
        )
      }
      if (
        externalUrl &&
        isSystemBrowserChordPopupRequest({ disposition, postBody }, systemBrowserChord)
      ) {
        openExternal(externalUrl)
        return { action: 'deny' }
      }
      if (this.openNewTabPopup(guest, request, observed)) {
        return { action: 'deny' }
      }

      // Why: file URLs are fine for in-pane previews, but must not spawn native child windows targeting local paths.
      const canOpenAsChild = normalizeBrowserPopupUrl(url) !== null
      if (browserTabId && canOpenAsChild) {
        const popupOptions = initiatedByDesktopUser
          ? SAFE_POPUP_WINDOW_OPTIONS
          : { ...SAFE_POPUP_WINDOW_OPTIONS, show: false }
        const openAsTabWithoutOpener = (
          options: PopupChildWindowOptions
        ): Electron.WebContents | null =>
          this.openNewTabPopup(guest, request, observed, popupChildOpener(options))
            ? discardPopupChildWindow(options, url)
            : null
        if (isNativeBrowserPopupRequest({ disposition, features, frameName })) {
          return allowNativeBrowserPopup({
            opener: guest,
            options: popupOptions,
            background: disposition === 'background-tab',
            canPresent: () => Boolean(this.resolvePopupOwnerContext(guest.id)),
            onCreated: (options) =>
              openAsTabWithoutOpener(options) ??
              this.createPopupChildWindowWithOriginBar(guest, url, options)
          })
        }
        // Why: OAuth may request size/position, but content must not create deceptive or inescapable native chrome.
        return {
          action: 'allow',
          overrideBrowserWindowOptions: popupOptions,
          // Why: default child windows lack an address bar; host in an Quirky origin-bar window so the destination is verifiable.
          createWindow: (options: PopupChildWindowOptions) =>
            openAsTabWithoutOpener(options) ??
            this.createPopupChildWindowWithOriginBar(guest, url, {
              ...options,
              show: popupOptions.show,
              // Link-created contents have no inherited session until we bind the opener's jar.
              webPreferences: { ...options.webPreferences, session: guest.session }
            })
        }
      } else if (externalUrl && !postBody && initiatedByDesktopUser) {
        openExternal(externalUrl)
      } else if (
        externalUrl ||
        !this.requestExternalAppLaunch(guest, url, () => referrer.url || null)
      ) {
        // Why: popup URLs can carry auth redirects/one-time tokens; surface only sanitized origin metadata.
        this.forwardOrQueuePopupEvent(guest.id, {
          origin: safeOrigin(url),
          action: 'blocked'
        })
      }
      return { action: 'deny' }
    })

    return () => {
      gesture.dispose()
      try {
        guest.off('did-create-window', handleDidCreateWindow)
      } catch {
        // guest may already be destroyed
      }
    }
  }

  /** Every route from a page into another app ends here, so they all share one prompt. */
  requestExternalAppLaunch(
    guest: Electron.WebContents,
    rawUrl: string | undefined,
    requestingUrl: () => string | null
  ): boolean {
    // Why: the top page's URL would credit an embedded frame's request to the site the user trusts.
    return requestBrowserExternalAppLaunch({
      requester: guest,
      target: this.resolvePagePromptTarget(guest),
      rawUrl,
      requestingUrl
    })
  }

  openNewTabPopup(
    guest: Electron.WebContents,
    request: NewBrowserTabPopupRequest,
    observed: ObservedBrowserGuestGesture | null,
    childOpener?: Electron.WebFrameMain | null
  ): boolean {
    const owner = this.resolvePopupOwnerContext(guest.id)
    const url =
      normalizeExternalBrowserUrl(request.url) ??
      (isLocalFileLinkFromLocalPage(guest, request.url) ? request.url : null)
    const tabRequest =
      childOpener === undefined
        ? isNewBrowserTabPopupIntent(request)
        : childOpener === null && isBrowserTabPopupRequest(request)
    if (!owner || !url || !tabRequest) {
      return false
    }
    const downloading = this.isAwaitingDownloadFrom(guest.id, owner.rootGuestWebContentsId)
    if (childOpener === undefined && !downloading && waitsForPopupOpener(request, observed)) {
      return false
    }
    if (!observed && !this.tryConsumePageInitiatedTab(owner.rootGuestWebContentsId)) {
      this.forwardOrQueuePopupEvent(guest.id, { origin: safeOrigin(url), action: 'blocked' })
      return true
    }
    if (downloading) {
      guest.downloadURL(url)
      return true
    }
    const agentOpened = observed?.byAgent === true || (!observed && this.isAgentLedGuest(guest.id))
    const opened = this.openLinkInQuirkyTab(
      owner.browserTabId,
      url,
      request.disposition !== 'background-tab' && !agentOpened
    )
    this.forwardOrQueuePopupEvent(guest.id, {
      origin: safeOrigin(url),
      action: opened ? 'opened-in-quirky' : 'blocked'
    })
    return true
  }
}

// Web pages must not reach the filesystem; only a local page may link to local files.
export function isLocalFileLinkFromLocalPage(guest: Electron.WebContents, url: string): boolean {
  return url.startsWith('file:') && guest.getURL().startsWith('file:')
}
