import { normalizeExternalBrowserUrl } from '../../shared/browser-url'
import { isFileLinkInGuestRoot, scopedBrowserFileLink } from './browser-file-navigation-policy'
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
import { BrowserManagerNavigation } from './browser-manager-navigation'
import { isBrowserRouteGuestPopup } from './browser-route-guest-popup-ownership'
import { requestBrowserExternalAppLaunch } from './browser-external-app-launch'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from './browser-guest-noopener-popup'
import {
  creditBrowserViewerInput,
  takeBrowserViewerInputCredit,
  watchBrowserPrintInput
} from './browser-page-input-credit'

export abstract class BrowserManagerGuestPopupPolicy extends BrowserManagerNavigation {
  protected installGuestPopupPolicy(guest: Electron.WebContents): () => void {
    const stopPrintInput = watchBrowserPrintInput(guest, () =>
      this.resolvePrintCreditTarget(guest.id)
    )
    // Why: a fresh input marks a click, which bypasses the page-initiated tab budget.
    const gesture = trackBrowserGuestInputGesture(guest, undefined, {
      onActivatingInput: (byAgent) => {
        const byViewer = creditBrowserViewerInput(guest)
        if (!byAgent || byViewer) {
          this.releaseAgentLead(guest.id)
        }
      },
      isDirectDesktopInput: () => !this.isListedAsServerPage(guest.id),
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
      const initiatedByDesktopUser =
        observed?.byAgent === false && !this.isListedAsServerPage(guest.id)
      const request = { url, frameName, disposition, postBody }
      const noOpener = resolveGuestNoOpenerPopup({ source: guest, gesture, ...request, features })
      const canReroute = !noOpener.preserveSandbox
      const ownerContext = this.resolvePopupOwnerContext(guest.id)
      const browserTabId = ownerContext?.browserTabId ?? null
      const externalUrl = normalizeExternalBrowserUrl(url)
      const openExternal = (targetUrl: string): void => {
        openPopupInSystemBrowser(targetUrl, (origin) =>
          this.forwardOrQueuePopupEvent(guest.id, { origin, action: 'opened-external' })
        )
      }
      if (
        canReroute &&
        externalUrl &&
        isSystemBrowserChordPopupRequest({ disposition, postBody }, systemBrowserChord)
      ) {
        openExternal(externalUrl)
        return { action: 'deny' }
      }
      if (
        canReroute &&
        this.openNewTabPopup(guest, request, observed, noOpener.isGuestNoOpener ? null : undefined)
      ) {
        return { action: 'deny' }
      }

      // Why: file URLs are fine for in-pane previews, but must not spawn native child windows targeting local paths.
      const canOpenAsChild = normalizeBrowserPopupUrl(url) !== null
      if (browserTabId && canOpenAsChild) {
        return buildManagedGuestChildPopupResponse({
          guest,
          url,
          frameName,
          disposition,
          features,
          referrer,
          noOpener,
          baseOptions: initiatedByDesktopUser
            ? SAFE_POPUP_WINDOW_OPTIONS
            : { ...SAFE_POPUP_WINDOW_OPTIONS, show: false },
          hasOwner: () => Boolean(this.resolvePopupOwnerContext(guest.id)),
          tryOpenAsTabWithoutOpener: (childOpener) =>
            this.openNewTabPopup(guest, request, observed, childOpener),
          createChildWindow: (options) =>
            this.createPopupChildWindowWithOriginBar(guest, url, options)
        })
      } else if (canReroute && externalUrl && !postBody && initiatedByDesktopUser) {
        openExternal(externalUrl)
      } else if (
        !canReroute ||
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
      stopPrintInput()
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
    requestingUrl: () => string | null,
    allowUnattended = false
  ): boolean {
    // Why: the top page's URL would credit an embedded frame's request to the site the user trusts.
    return requestBrowserExternalAppLaunch({
      requester: guest,
      target: this.resolvePagePromptTarget(guest),
      rawUrl,
      allowUnattended,
      requestingUrl
    })
  }

  openNewTabPopup(
    guest: Electron.WebContents,
    request: NewBrowserTabPopupRequest,
    observed: ObservedBrowserGuestGesture | null,
    childOpener?: Electron.WebFrameMain | null
  ): boolean {
    const tabRequest =
      childOpener === undefined
        ? isNewBrowserTabPopupIntent(request)
        : childOpener === null && isBrowserTabPopupRequest(request)
    if (!tabRequest) {
      return false
    }
    const owner = this.resolvePopupOwnerContext(guest.id)
    if (!owner) {
      return false
    }
    const url = normalizeExternalBrowserUrl(request.url)
    if (!url && !isFileLinkInGuestRoot(guest, request.url)) {
      return false
    }
    const downloading = this.isAwaitingDownloadFrom(guest.id, owner.rootGuestWebContentsId)
    if (childOpener === undefined && !downloading && waitsForPopupOpener(request, observed)) {
      return false
    }
    if (!observed && !this.tryConsumePageInitiatedTab(owner.rootGuestWebContentsId)) {
      this.forwardOrQueuePopupEvent(guest.id, {
        origin: safeOrigin(request.url),
        action: 'blocked'
      })
      return true
    }
    const pairedDeviceId = downloading ? undefined : takeBrowserViewerInputCredit(guest)
    const agentOpened =
      observed?.byAgent === true || (!observed && !pairedDeviceId && this.isAgentLedGuest(guest.id))
    const open = (target: string): void => {
      if (downloading) {
        guest.downloadURL(target)
        return
      }
      const opened = this.openLinkInQuirkyTab(
        owner.browserTabId,
        target,
        request.disposition !== 'background-tab' && !agentOpened,
        pairedDeviceId
      )
      this.forwardOrQueuePopupEvent(guest.id, {
        origin: safeOrigin(target),
        action: opened ? 'opened-in-quirky' : 'blocked'
      })
    }
    if (url) {
      open(url)
    } else {
      void scopedBrowserFileLink(guest, request.url).then((target) => {
        const current = this.resolvePopupOwnerContext(guest.id)
        if (
          guest.isDestroyed() ||
          current?.browserTabId !== owner.browserTabId ||
          current.rootGuestWebContentsId !== owner.rootGuestWebContentsId
        ) {
          return
        }
        if (target) {
          open(target)
        } else {
          this.forwardOrQueuePopupEvent(guest.id, {
            origin: safeOrigin(request.url),
            action: 'blocked'
          })
        }
      })
    }
    return true
  }
}
