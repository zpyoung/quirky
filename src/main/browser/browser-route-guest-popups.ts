import type { Session, WebContents } from 'electron'
import { QUIRKY_BROWSER_BLANK_URL } from '../../shared/constants'
import {
  isBlankBrowserPopupUrl,
  normalizeBrowserPopupUrl,
  waitsForPopupOpener,
  type NewBrowserTabPopupRequest
} from './browser-popup-new-tab-intent'
import { enforceBrowserRouteWebRtcPolicy } from './browser-route-webrtc-policy'
import { creditBrowserViewerInput } from './browser-page-input-credit'
import {
  trackBrowserGuestInputGesture,
  type BrowserGuestInputGesture,
  type ObservedBrowserGuestGesture
} from './browser-guest-input-gesture'
import {
  registerBrowserRouteGuestPopup,
  releaseBrowserRouteGuestPopup
} from './browser-route-guest-popup-ownership'
import {
  ROUTE_POPUP_WINDOW_OPTIONS,
  type BrowserRouteGuestPopupWindow
} from './browser-route-guest-popup-window-options'
import { openPopupWithOriginBar, type PopupChildWindowOptions } from './popup-origin-bar-window'
import { discardPopupChildWindow } from './browser-popup-child-replacement'
import { allowPageUnload } from './browser-guest-unload-policy'
import { trackBrowserPopupUserAgentDemand } from './browser-guest-frame-user-agent-demand'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from './browser-guest-noopener-popup'

/** Bounded so a page holding a real gesture stream cannot paper the desktop in windows. */
export const MAX_BROWSER_ROUTE_GUEST_POPUPS = 4

export type BrowserRouteGuestPopupDependencies = {
  getPartitionForSession: (session: Session) => string | null
  /** Route guests replace the manager's popup handler, so a denial is otherwise entirely silent. */
  reportBlockedPopup?: (input: { openerWebContentsId: number; url: string }) => void
  openNewTabPopup?: (
    source: WebContents,
    request: NewBrowserTabPopupRequest,
    observed: ObservedBrowserGuestGesture | null,
    childOpener?: Electron.WebFrameMain | null
  ) => boolean
  releaseAgentLead?: (guestId: number) => void
  isAgentCommandShownHere?: (guestId: number) => boolean
  /** Seam for tests; production always opens the shared origin-bar window. */
  openPopupWindow?: (
    options: PopupChildWindowOptions,
    targetUrl: string,
    prepareContent: (contents: WebContents) => boolean
  ) => BrowserRouteGuestPopupWindow
}

export type BrowserRouteGuestPopupController = {
  windowOpenHandler: (details?: PopupRequest) => Electron.WindowOpenHandlerResponse
  /** Fence: opener closed, retired, suspended, or its lease/authority is gone. */
  closeAll: () => void
  dispose: () => void
}

type PopupRequest = {
  url?: string
  referrer?: Electron.Referrer
  postBody?: Electron.PostBody | null
  disposition?: string
  features?: string
  frameName?: string
}

export function createBrowserRouteGuestPopupController(input: {
  opener: WebContents
  partition: string
  /** Blank popup documents still require live route authority. */
  isNavigationAllowed: (url: string) => boolean
  dependencies: BrowserRouteGuestPopupDependencies
}): BrowserRouteGuestPopupController {
  const openPopupWindow = input.dependencies.openPopupWindow ?? openPopupWithOriginBar
  const popups = new Set<BrowserRouteGuestPopupWindow>()
  let pendingDirect = 0
  const popupCapReached = (): boolean =>
    popups.size + pendingDirect >= MAX_BROWSER_ROUTE_GUEST_POPUPS
  const gestures = new Set<BrowserGuestInputGesture>()
  const popupWebContentsIds = new Set<number>()
  const { isAgentCommandShownHere, releaseAgentLead, openNewTabPopup } = input.dependencies
  const gestureOptions = (guest: WebContents) => ({
    isAgentCommandShownHere,
    onActivatingInput: (byAgent: boolean) => {
      const byViewer = creditBrowserViewerInput(guest)
      if ((!byAgent || byViewer) && !input.opener.isDestroyed()) {
        releaseAgentLead?.(input.opener.id)
      }
    }
  })
  const openerGesture = trackBrowserGuestInputGesture(
    input.opener,
    undefined,
    gestureOptions(input.opener)
  )
  gestures.add(openerGesture)
  // Why only dispose latches: fencing must be reversible, because a reconnected page regains
  // navigation authority and its OAuth popups have to work again. `isNavigationAllowed` is what
  // holds new popups shut while the page is fenced.
  let disposed = false

  const navigationAllowed = (url: string): boolean =>
    input.isNavigationAllowed(isBlankBrowserPopupUrl(url) ? QUIRKY_BROWSER_BLANK_URL : url)

  const onPopupNavigate = (event: Electron.Event, url: string): void => {
    if (disposed || !normalizeBrowserPopupUrl(url) || !navigationAllowed(url)) {
      event.preventDefault()
    }
  }

  const preparePopupContents = (contents: WebContents): boolean => {
    let contentsPartition: string | null = null
    let popupWebContentsId = 0
    try {
      contentsPartition = input.dependencies.getPartitionForSession(contents.session)
      popupWebContentsId = contents.id
    } catch {
      contentsPartition = null
    }
    if (
      disposed ||
      contentsPartition !== input.partition ||
      !navigationAllowed(QUIRKY_BROWSER_BLANK_URL)
    ) {
      return false
    }
    // Fail closed exactly like guest admission: no WebRTC policy, no content — otherwise the STUN
    // UDP leak the route guests already close reopens through popups.
    if (!enforceBrowserRouteWebRtcPolicy(contents, () => {})) {
      return false
    }
    const gesture = trackBrowserGuestInputGesture(contents, undefined, gestureOptions(contents))
    gestures.add(gesture)
    try {
      // Descendants inherit the same envelope; nothing about being a popup relaxes it.
      contents.setWindowOpenHandler(buildWindowOpenHandler(contents, gesture))
      contents.on('will-navigate', onPopupNavigate)
      contents.on('will-redirect', onPopupNavigate)
      // Why here: route popups skip attachGuestPolicies, so the browsing guests' unload rule never reaches them.
      contents.on('will-prevent-unload', allowPageUnload)
      trackBrowserPopupUserAgentDemand(contents)
      // Ownership before first load: a download can start on the popup's very first navigation, and
      // an unowned route popup fails closed instead of routing to the opener's remote workspace.
      // Descendants register against the root opener, so a chain never needs walking.
      registerPopupOwnership(popupWebContentsId)
      if (disposed || !navigationAllowed(QUIRKY_BROWSER_BLANK_URL)) {
        releasePopupOwnership(popupWebContentsId)
        gestures.delete(gesture)
        gesture.dispose()
        return false
      }
      contents.once('destroyed', () => {
        releasePopupOwnership(popupWebContentsId)
        gestures.delete(gesture)
        gesture.dispose()
      })
    } catch {
      releasePopupOwnership(popupWebContentsId)
      gestures.delete(gesture)
      gesture.dispose()
      return false
    }
    return true
  }

  const registerPopupOwnership = (popupWebContentsId: number): void => {
    let openerWebContentsId = 0
    try {
      openerWebContentsId = input.opener.id
    } catch {
      return
    }
    popupWebContentsIds.add(popupWebContentsId)
    registerBrowserRouteGuestPopup({ popupWebContentsId, openerWebContentsId })
  }

  const reportBlockedPopup = (rawUrl: unknown): void => {
    try {
      input.dependencies.reportBlockedPopup?.({
        openerWebContentsId: input.opener.id,
        url: typeof rawUrl === 'string' ? rawUrl : ''
      })
    } catch {
      // A missing notice must never turn a denial into an exception the page can observe.
    }
  }

  const releasePopupOwnership = (popupWebContentsId: number): void => {
    popupWebContentsIds.delete(popupWebContentsId)
    releaseBrowserRouteGuestPopup(popupWebContentsId)
  }

  const openPopup = (options: PopupChildWindowOptions, targetUrl: string): WebContents => {
    if (!options.webContents && !options.nativeWindow && !options.loadInitialUrl) {
      reportBlockedPopup(targetUrl)
    }
    const popup = openPopupWindow(options, targetUrl, preparePopupContents)
    popups.add(popup)
    popup.onClosed(() => popups.delete(popup))
    if (disposed) {
      popup.close()
    }
    return popup.contentWebContents
  }

  function buildWindowOpenHandler(
    source: WebContents,
    gesture: BrowserGuestInputGesture
  ): (details?: PopupRequest) => Electron.WindowOpenHandlerResponse {
    return (details) => {
      const observed = gesture.consume()
      const normalized = normalizeBrowserPopupUrl(details?.url)
      const request = {
        url: details?.url ?? '',
        frameName: details?.frameName ?? '',
        disposition: details?.disposition ?? '',
        postBody: details?.postBody
      }
      const noOpener = resolveGuestNoOpenerPopup({
        source,
        gesture,
        ...request,
        features: details?.features
      })
      const canReroute = !noOpener.preserveSandbox
      const permitted = !disposed && normalized !== null && navigationAllowed(normalized)
      if (
        permitted &&
        canReroute &&
        openNewTabPopup?.(source, request, observed, noOpener.isGuestNoOpener ? null : undefined)
      ) {
        return { action: 'deny' }
      }
      if (
        !permitted ||
        !observed ||
        (popupCapReached() &&
          !(
            canReroute &&
            !noOpener.isGuestNoOpener &&
            openNewTabPopup &&
            waitsForPopupOpener(request, observed)
          ))
      ) {
        // Not when disposed: the opener is gone, so there is no pane left to tell.
        if (!disposed) {
          reportBlockedPopup(details?.url)
        }
        return { action: 'deny' }
      }
      const options = {
        ...ROUTE_POPUP_WINDOW_OPTIONS,
        show: !observed.byAgent,
        // The opener's cookie jar also holds the fixed SOCKS proxy for this route.
        webPreferences: { ...ROUTE_POPUP_WINDOW_OPTIONS.webPreferences, partition: input.partition }
      }
      const hasOwner = (): boolean => !disposed && navigationAllowed(normalized)
      return buildManagedGuestChildPopupResponse({
        guest: source,
        ...details,
        url: request.url,
        noOpener,
        baseOptions: options,
        hasOwner,
        onDirectStart: () => {
          pendingDirect++
        },
        onDirectSettled: () => {
          pendingDirect--
        },
        openDirect: (childOptions) => {
          if (!hasOwner()) {
            return
          }
          if (popups.size >= MAX_BROWSER_ROUTE_GUEST_POPUPS) {
            reportBlockedPopup(request.url)
          } else {
            openPopup(childOptions, request.url)
          }
        },
        nativeOpensAsTab: false,
        tryOpenAsTabWithoutOpener: (childOpener) =>
          hasOwner() && openNewTabPopup?.(source, request, observed, childOpener) === true,
        createChildWindow: (childOptions) => {
          if (popupCapReached()) {
            reportBlockedPopup(request.url)
            return discardPopupChildWindow(childOptions, request.url)
          }
          if (childOptions.nativeWindow) {
            return hasOwner()
              ? openPopup(childOptions, request.url)
              : discardPopupChildWindow(childOptions, request.url)
          }
          // A modified GET may hand over no page. Reopening a POST would lose its body.
          const loadInitialUrl =
            !childOptions.webContents &&
            canReroute &&
            !request.postBody &&
            !isBlankBrowserPopupUrl(normalized)
          return openPopup(
            { ...childOptions, show: options.show && hasOwner(), loadInitialUrl },
            request.url
          )
        }
      })
    }
  }

  // Set iteration tolerates the re-entrant delete that close() triggers through onClosed.
  const closeAll = (): void => {
    for (const popup of popups) {
      popups.delete(popup)
      try {
        popup.close()
      } catch {}
    }
  }

  return {
    windowOpenHandler: buildWindowOpenHandler(input.opener, openerGesture),
    closeAll,
    dispose: () => {
      disposed = true
      closeAll()
      // The opener is gone, so its popups own nothing: drop ownership now rather than waiting for
      // each popup's `destroyed`, which would leave a window for a download to route to a dead page.
      for (const popupWebContentsId of popupWebContentsIds) {
        releasePopupOwnership(popupWebContentsId)
      }
      for (const gesture of gestures) {
        gestures.delete(gesture)
        gesture.dispose()
      }
    }
  }
}
