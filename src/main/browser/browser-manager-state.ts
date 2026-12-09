import { BrowserGrabSessionController } from './browser-grab-session-controller'
import type { BrowserCertificateTrustController } from './browser-certificate-trust-controller'
import type { BrowserSiteDisplayController } from './browser-site-display-controller'
import {
  createPageInitiatedTabBudget,
  type PageInitiatedTabBudget
} from './browser-page-initiated-tab-budget'
import type { KeybindingOverrides } from '../../shared/keybindings'
import type { BrowserLoadError } from '../../shared/browser-workspace-types'
import { resolveBrowserRouteGuestPopupOpener } from './browser-route-guest-popup-ownership'
import type { BrowserPagePromptTarget } from './browser-page-prompts'
import { browserPagePromptStreamTarget } from './browser-page-prompt-viewers'
import type {
  ActiveDownload,
  CdpUserAgentOverrideState,
  PendingMainFrameNavigation,
  PendingPermissionEvent,
  PendingPopupEvent,
  BrowserGuestPolicy,
  BrowserManagerLoadError,
  PopupOwnerContext
} from './browser-manager-types'
import type {
  BrowserDownloadFinishedEvent,
  BrowserDownloadProgressEvent,
  BrowserLoadStall
} from '../../shared/browser-guest-events'
import type { BrowserGrabCancelReason } from '../../shared/browser-grab-types'
import { BrowserManagerViewportScrollState } from './browser-manager-viewport-scroll-state'
import { BrowserGuestDevToolsDock } from './browser-guest-devtools-dock'
import { createKeyedTrailingEdgeCoalescer } from '../runtime/keyed-trailing-edge-coalescer'

type OffscreenTabActions = {
  open(request: {
    worktreeId: string
    profileId: string | null
    url: string
    pairedDeviceId?: string
  }): void
  showPopup(worktreeId: string, browserPageId: string, pairedDeviceId: string): void
}

export abstract class BrowserManagerState extends BrowserManagerViewportScrollState {
  protected abstract attachGuestPolicies(
    guest: Electron.WebContents,
    inheritedOwnerContext?: PopupOwnerContext | null,
    policy?: BrowserGuestPolicy
  ): void

  protected abstract forwardOrQueuePopupEvent(
    guestWebContentsId: number,
    event: PendingPopupEvent
  ): void

  protected abstract cancelPendingDownloadsForGuest(guestWebContentsId: number): void

  protected abstract cleanupGuestPolicyAttachment(guestWebContentsId: number): void
  protected abstract notifyBrowserGuestStateChanged(webContentsId: number): void
  protected abstract buildLoadError(
    code: number,
    description: string,
    rawUrl: string
  ): BrowserLoadError
  protected abstract forwardOrQueueGuestLoadFailure(
    guestWebContentsId: number,
    loadError: BrowserManagerLoadError
  ): void
  protected abstract forwardOrQueuePermissionDenied(
    guestWebContentsId: number,
    event: PendingPermissionEvent
  ): void
  protected abstract flushPendingLoadFailure(browserTabId: string, guestWebContentsId: number): void
  protected abstract flushPendingLoadStall(browserTabId: string, guestWebContentsId: number): void
  protected abstract sendLoadStall(
    browserPageId: string,
    webContentsId: number,
    stall: BrowserLoadStall | null
  ): void
  protected abstract flushPendingPermissionEvents(
    browserTabId: string,
    guestWebContentsId: number
  ): void
  protected abstract flushPendingPopupEvents(browserTabId: string, guestWebContentsId: number): void
  protected abstract flushPendingDownloadRequests(
    browserTabId: string,
    guestWebContentsId: number
  ): void
  protected abstract setupContextMenu(browserTabId: string, guest: Electron.WebContents): void
  protected abstract setupGrabShortcut(browserTabId: string, guest: Electron.WebContents): void
  protected abstract setupShortcutForwarding(
    browserTabId: string,
    guest: Electron.WebContents
  ): void
  protected abstract setupMouseWheelZoomForwarding(
    browserTabId: string,
    guest: Electron.WebContents
  ): void
  protected abstract setupTargetUrlForwarding(
    browserTabId: string,
    guest: Electron.WebContents
  ): void
  protected abstract cancelGrabOp(browserTabId: string, reason: BrowserGrabCancelReason): void
  protected abstract hasActiveGrabOp(browserTabId: string): boolean
  protected abstract unregisterGuest(
    browserTabId: string,
    reason?: 'page-closed' | 'guest-destroyed'
  ): void
  protected abstract cancelDownloadInternal(
    downloadId: string,
    reason: string,
    status?: 'canceled' | 'failed'
  ): void
  protected abstract bindDownloadToTab(downloadId: string, browserTabId: string): void
  protected abstract flushDownloadSnapshot(downloadId: string): void
  protected abstract sendDownloadStarted(downloadId: string): void
  protected abstract sendDownloadProgress(
    browserTabId: string | null,
    payload: BrowserDownloadProgressEvent
  ): void
  protected abstract sendDownloadFinished(
    browserTabId: string | null,
    payload: BrowserDownloadFinishedEvent
  ): void
  protected abstract settleClientHostedDownload(
    download: ActiveDownload,
    status: BrowserDownloadFinishedEvent['status'],
    failure: string | null
  ): Promise<void>
  protected abstract finishDownloadInternal(
    downloadId: string,
    status: BrowserDownloadFinishedEvent['status'],
    error: string | null
  ): void
  protected abstract getDownloadReceivedBytes(item: Electron.DownloadItem): number
  protected abstract isAwaitingDownloadFrom(
    guestWebContentsId: number,
    rootGuestWebContentsId: number
  ): boolean
  protected abstract openLinkInQuirkyTab(
    browserTabId: string,
    rawUrl: string,
    activate?: boolean,
    pairedDeviceId?: string
  ): boolean

  protected settingsResolver:
    | (() => {
        keybindings?: KeybindingOverrides
        mobileEmulatorEnabled?: boolean
      })
    | null = null
  protected readonly webContentsIdByTabId = new Map<string, number>()
  // Why: reverse map gives O(1) guest→tab lookups on every mouse/load/permission/popup event.
  protected readonly tabIdByWebContentsId = new Map<number, string>()
  protected readonly popupOwnerContextByGuestId = new Map<number, PopupOwnerContext>()
  // Why: keyed by the opener tree's root so named child popups can't each mint a fresh tab quota.
  protected readonly pageInitiatedTabBudgetByRootGuestId = new Map<number, PageInitiatedTabBudget>()
  // Why: guests are keyed by page id but renderer visibility by workspace id; bridge the mismatch to activate the right tab before capture.
  protected readonly workspaceIdByPageId = new Map<string, string>()
  protected readonly sessionProfileIdByPageId = new Map<string, string | null>()
  // Why: serialize per-tab setViewportOverride so rapid toggles don't interleave CDP commands and leave emulation in a wrong state.
  protected readonly viewportOpsByTabId = new Map<string, Promise<unknown>>()
  // Why: the confirmed CDP identity outranks getUserAgent; pending intent keeps rapid navigations
  // ordered without claiming a failed write was installed.
  protected readonly cdpUserAgentOverrideStateByGuestId = new Map<
    number,
    CdpUserAgentOverrideState
  >()
  // Why: the in-flight main-frame navigation target, held only until commit or failure — getURL()
  // still reports the outgoing page until then. See resolveTabNavigationUrl.
  protected readonly pendingNavigationByGuestId = new Map<number, PendingMainFrameNavigation>()
  protected readonly contextMenuCleanupByTabId = new Map<string, () => void>()
  protected readonly grabShortcutCleanupByTabId = new Map<string, () => void>()
  protected readonly shortcutForwardingCleanupByTabId = new Map<string, () => void>()
  protected readonly mouseWheelZoomCleanupByTabId = new Map<string, () => void>()
  protected readonly targetUrlCleanupByTabId = new Map<string, () => void>()
  protected readonly annotationViewportBridgeOpsByTabId = new Map<
    string,
    {
      tail: Promise<unknown>
      latestEnable?: Promise<boolean>
      latestByToken: Map<string, Promise<boolean>>
    }
  >()
  protected readonly worktreeIdByTabId = new Map<string, string>()
  protected readonly policyAttachedGuestIds = new Set<number>()
  protected readonly offscreenGuestIds = new Set<number>()
  protected readonly devToolsDock = new BrowserGuestDevToolsDock()
  protected readonly policyCleanupByGuestId = new Map<number, () => void>()
  protected readonly loadErrorsByGuestId = new Map<number, BrowserLoadError>()
  // Why: did-start-navigation hides the overlay optimistically; stash the cleared error so did-fail-load(-3) can restore an aborted nav.
  protected readonly clearedLoadErrorsByGuestId = new Map<number, BrowserLoadError>()
  // Why: offscreen pages have no renderer to hold their icon for session-tab rows.
  protected readonly remoteTabFaviconUrlByGuestId = new Map<number, string>()
  protected browserGuestStateChangedListener: ((worktreeId: string) => void) | null = null
  protected offscreenTabActions: OffscreenTabActions | null = null
  protected readonly offscreenGuestStateNotices = createKeyedTrailingEdgeCoalescer(
    (guestId) => this.notifyBrowserGuestStateChanged(Number(guestId)),
    { flushMs: 250, maxWaitMs: 1000 }
  )
  protected certificateTrustController: BrowserCertificateTrustController | null = null
  protected siteDisplayController: BrowserSiteDisplayController | null = null
  protected shouldForwardDictationShortcut: (() => boolean) | null = null
  protected readonly pendingLoadFailuresByGuestId = new Map<
    number,
    { code: number; description: string; validatedUrl: string }
  >()
  protected readonly pendingLoadStallsByGuestId = new Map<number, BrowserLoadStall>()
  /** The page showing a guest's stall; cleanup unmaps the guest before its clear is sent. */
  protected readonly loadStallPageIdByGuestId = new Map<number, string>()
  protected readonly pendingPermissionEventsByGuestId = new Map<number, PendingPermissionEvent[]>()
  protected readonly pendingPopupEventsByGuestId = new Map<number, PendingPopupEvent[]>()
  protected readonly pendingDownloadIdsByGuestId = new Map<number, string[]>()
  protected readonly downloadsById = new Map<string, ActiveDownload>()
  protected readonly grabSessionController = new BrowserGrabSessionController()

  setDictationShortcutForwardingPredicate(predicate: (() => boolean) | null): void {
    this.shouldForwardDictationShortcut = predicate
  }

  setBrowserGuestStateChangedListener(listener: ((worktreeId: string) => void) | null): void {
    this.browserGuestStateChangedListener = listener
  }

  setOffscreenTabActions(actions: OffscreenTabActions | null): void {
    this.offscreenTabActions = actions
  }

  protected notifyWorktreeBrowserGuestStateChanged(worktreeId: string): void {
    try {
      this.browserGuestStateChangedListener?.(worktreeId)
    } catch (error) {
      console.error('[browser-manager] browser guest state listener failed', error)
    }
  }

  protected isListedAsServerPage(guestId: number): boolean {
    const owner = this.resolvePopupOwnerContext(guestId)
    return this.offscreenGuestIds.has(owner?.rootGuestWebContentsId ?? guestId)
  }

  setCertificateTrustController(controller: BrowserCertificateTrustController): void {
    this.certificateTrustController = controller
  }

  setSiteDisplayController(controller: BrowserSiteDisplayController): void {
    this.siteDisplayController = controller
  }

  installCertificateRequestGuard(session: Electron.Session): void {
    this.certificateTrustController?.installSessionRequestGuard(session)
  }

  removeCertificateRequestGuard(session: Electron.Session): void {
    this.certificateTrustController?.removeSessionRequestGuard(session)
  }

  setSettingsResolver(
    resolver: () => {
      keybindings?: KeybindingOverrides
      mobileEmulatorEnabled?: boolean
    }
  ): void {
    this.settingsResolver = resolver
  }

  // Why: a debugger detach clears every CDP override Chromium holds, including the UA override and
  // device metrics, so both records must be dropped or navigation believes they still stand.
  protected trackDebuggerDetachForCdpOverrides(guest: Electron.WebContents): () => void {
    const onDetach = (): void => {
      this.cdpUserAgentOverrideStateByGuestId.delete(guest.id)
      const browserTabId = this.tabIdByWebContentsId.get(guest.id)
      if (browserTabId) {
        this.recordAppliedViewportOverride(browserTabId, guest.id, null)
      }
    }
    try {
      guest.debugger.on('detach', onDetach)
    } catch {
      /* debugger may be unavailable */
    }
    return () => {
      try {
        guest.debugger.off('detach', onDetach)
      } catch {
        /* guest may already be destroyed */
      }
    }
  }

  getRendererContextForGuest(
    guestWebContentsId: number
  ): { browserPageId: string; renderer: Electron.WebContents } | null {
    const browserPageId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    if (!browserPageId) {
      return null
    }
    const renderer = this.resolveRendererForBrowserTab(browserPageId)
    return renderer ? { browserPageId, renderer } : null
  }

  /** Where a prompt from this page or popup shows; null when it has no window on this machine. */
  resolvePagePromptTarget(guest: Electron.WebContents): BrowserPagePromptTarget | null {
    const context = this.getRendererContextForGuest(guest.id)
    if (context) {
      return context
    }
    // Why: a new tab's webview starts loading before its window registers it.
    const awaitingRegistration =
      this.policyAttachedGuestIds.has(guest.id) &&
      !this.tabIdByWebContentsId.has(guest.id) &&
      !this.popupOwnerContextByGuestId.has(guest.id) &&
      !this.offscreenGuestIds.has(guest.id) &&
      guest.getType() === 'webview'
    if (awaitingRegistration) {
      return 'awaiting-registration'
    }
    const streamGuestId =
      this.resolvePopupOwnerContext(guest.id)?.rootGuestWebContentsId ?? guest.id
    return browserPagePromptStreamTarget(streamGuestId) ? { streamGuestId } : null
  }

  protected resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId: number): string | null {
    return this.resolvePopupOwnerContext(guestWebContentsId)?.browserTabId ?? null
  }

  protected resolvePopupOwnerContext(guestWebContentsId: number): PopupOwnerContext | null {
    const browserTabId = this.tabIdByWebContentsId.get(guestWebContentsId)
    if (browserTabId) {
      return { browserTabId, rootGuestWebContentsId: guestWebContentsId }
    }
    // Route popups live in an Quirky-built window, so they never pass through did-create-window and
    // have no inherited context; their owning page comes from the route popup registry instead.
    const routeOpenerWebContentsId = resolveBrowserRouteGuestPopupOpener(guestWebContentsId)
    if (routeOpenerWebContentsId !== null) {
      const openerTabId = this.tabIdByWebContentsId.get(routeOpenerWebContentsId)
      return openerTabId
        ? { browserTabId: openerTabId, rootGuestWebContentsId: routeOpenerWebContentsId }
        : null
    }
    const inherited = this.popupOwnerContextByGuestId.get(guestWebContentsId)
    if (
      inherited &&
      this.webContentsIdByTabId.get(inherited.browserTabId) === inherited.rootGuestWebContentsId
    ) {
      return inherited
    }
    this.popupOwnerContextByGuestId.delete(guestWebContentsId)
    return null
  }

  /** Shared across the whole opener tree, so a chain of popups draws from one budget. */
  protected tryConsumePageInitiatedTab(rootGuestWebContentsId: number): boolean {
    let budget = this.pageInitiatedTabBudgetByRootGuestId.get(rootGuestWebContentsId)
    if (!budget) {
      budget = createPageInitiatedTabBudget()
      this.pageInitiatedTabBudgetByRootGuestId.set(rootGuestWebContentsId, budget)
    }
    return budget.tryConsume(Date.now())
  }
}
