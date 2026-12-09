import { normalizeExternalBrowserUrl } from '../../shared/browser-url'
import { trackBrowserGuestInputGesture } from './browser-guest-input-gesture'
import {
  isNewBrowserTabPopupIntent,
  isBrowserTabPopupRequest,
  isSystemBrowserChordPopupRequest,
  normalizeBrowserPopupUrl
} from './browser-popup-new-tab-intent'
import { openPopupInSystemBrowser } from './browser-popup-system-browser'
import { safeOrigin } from './browser-manager-types'
import { BrowserManagerNavigation } from './browser-manager-navigation'
import { isBrowserRouteGuestPopup } from './browser-route-guest-popup-ownership'
import { requestBrowserExternalAppLaunch } from './browser-external-app-launch'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from './browser-guest-noopener-popup'

export abstract class BrowserManagerGuestPopupPolicy extends BrowserManagerNavigation {
  protected installGuestPopupPolicy(guest: Electron.WebContents): () => void {
    // Why: a fresh input marks a click, which bypasses the page-initiated tab budget.
    const gesture = trackBrowserGuestInputGesture(guest)
    const handleDidCreateWindow = (window: Electron.BrowserWindow): void => {
      // Why: popup descendants inherit the opener's owner context but must not replace its primary registration.
      if (!isBrowserRouteGuestPopup(window.webContents.id)) {
        this.attachGuestPolicies(window.webContents, this.resolvePopupOwnerContext(guest.id))
      }
    }
    guest.on('did-create-window', handleDidCreateWindow)
    guest.setWindowOpenHandler(({ url, frameName, disposition, postBody, features, referrer }) => {
      // Why: as in Chrome, every open spends the click, so a popup's click cannot fund a later tab.
      const systemBrowserChord = gesture.takeSystemBrowserChord()
      const clicked = gesture.consume()
      const request = { url, frameName, disposition, postBody }
      const noOpener = resolveGuestNoOpenerPopup({ source: guest, gesture, ...request, features })
      const allowTab = !noOpener.preserveSandbox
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
      const newTabUrl = externalUrl ?? (isLocalFileLinkFromLocalPage(guest, url) ? url : null)
      const openInTab = (targetUrl: string): void => {
        const opened =
          ownerContext !== null &&
          (clicked || this.tryConsumePageInitiatedTab(ownerContext.rootGuestWebContentsId)) &&
          this.openLinkInQuirkyTab(
            ownerContext.browserTabId,
            targetUrl,
            disposition !== 'background-tab'
          )
        this.forwardOrQueuePopupEvent(guest.id, {
          origin: safeOrigin(targetUrl),
          action: opened ? 'opened-in-quirky' : 'blocked'
        })
      }
      // Why: one rule for every link and window.open; opener-dependent shapes are excluded by
      // isNewBrowserTabPopupIntent and still get a real child window below.
      if (
        allowTab &&
        ownerContext &&
        newTabUrl &&
        isNewBrowserTabPopupIntent({ url, frameName, disposition, postBody })
      ) {
        // Why: one activation lets a page loop window.open, and each routed tab persists into
        // workspace session state, so only opens beyond the observed clicks draw on the budget.
        if (!clicked && !this.tryConsumePageInitiatedTab(ownerContext.rootGuestWebContentsId)) {
          this.forwardOrQueuePopupEvent(guest.id, {
            origin: safeOrigin(newTabUrl),
            action: 'blocked'
          })
          return { action: 'deny' }
        }
        // A new tab's download would miss the agent's `download` claim, so save the link here.
        if (this.isAwaitingDownloadFrom(guest.id, ownerContext.rootGuestWebContentsId)) {
          guest.downloadURL(newTabUrl)
          return { action: 'deny' }
        }
        if (
          this.openLinkInQuirkyTab(
            ownerContext.browserTabId,
            newTabUrl,
            disposition !== 'background-tab'
          )
        ) {
          this.forwardOrQueuePopupEvent(guest.id, {
            origin: safeOrigin(newTabUrl),
            action: 'opened-in-quirky'
          })
        }
        // Why: a recognized new-tab intent must never fall through to a native popup if its renderer vanished mid-open.
        return { action: 'deny' }
      }

      // Why: file URLs are fine for in-pane previews, but must not spawn native child windows targeting local paths.
      const canOpenAsChild = normalizeBrowserPopupUrl(url) !== null
      if (browserTabId && canOpenAsChild) {
        // Why: the OAuth rule keeps a tab-shaped GET out of tabs only to save its opener. A plain link
        // has none and a Cmd/Ctrl+Shift-click hands over no page at all, so both are ordinary tabs.
        const tabUrl =
          externalUrl && isBrowserTabPopupRequest({ frameName, disposition, postBody })
            ? externalUrl
            : null
        if (allowTab && noOpener.isGuestNoOpener && tabUrl) {
          openInTab(tabUrl)
          return { action: 'deny' }
        }
        return buildManagedGuestChildPopupResponse({
          guest,
          url,
          frameName,
          disposition,
          features,
          referrer,
          noOpener,
          hasOwner: () => Boolean(this.resolvePopupOwnerContext(guest.id)),
          tryOpenAsTabWithoutOpener: (childOpener) => {
            if (!tabUrl || childOpener !== null) {
              return false
            }
            openInTab(tabUrl)
            return true
          },
          createChildWindow: (options) =>
            this.createPopupChildWindowWithOriginBar(guest, url, options)
        })
      } else if (allowTab && externalUrl && !postBody) {
        openExternal(externalUrl)
      } else if (!this.requestExternalAppLaunch(guest, url, () => referrer.url || null)) {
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
}

// Web pages must not reach the filesystem; only a local page may link to local files.
export function isLocalFileLinkFromLocalPage(guest: Electron.WebContents, url: string): boolean {
  return url.startsWith('file:') && guest.getURL().startsWith('file:')
}
