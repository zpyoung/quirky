import { webContents } from 'electron'
import { rendererPublicationThrottle } from '../window/renderer-publication-throttle'
import { BrowserManagerState } from './browser-manager-state'
import { focusGuardUnavailableError, guardPaneFocusForAgentInput } from './agent-input-focus-guard'
import {
  BrowserAgentActivity,
  type AgentCommandLease,
  type AgentPointerInput
} from './browser-agent-activity'
import { BrowserPageEvents, type BrowserPageEvent } from './browser-page-events'
import { browserPopupPageId, browserPopupPageWebContentsId } from './browser-popup-page-id'
import {
  listBrowserRouteGuestPopups,
  resolveBrowserRouteGuestPopupOpener
} from './browser-route-guest-popup-ownership'
import {
  browserViewerWithPrintCredit,
  withdrawBrowserPrintCredit
} from './browser-page-input-credit'
import { printForBrowserViewer } from './browser-print-viewers'

export abstract class BrowserManagerVisibility extends BrowserManagerState {
  private readonly capturePaintHolds = new Map<Electron.WebContents, Map<string, number>>()
  private readonly agentLedGuestIds = new Set<number>()
  private agentLeadListener: ((guestId: number, led: boolean) => void) | null = null

  // Why: non-capture commands only need the guest itself unthrottled; host paint stays parked.
  holdGuestActive(guestWebContentsId: number): () => void {
    const guest = webContents.fromId(guestWebContentsId)
    return guest && !guest.isDestroyed() ? rendererPublicationThrottle.acquire(guest) : () => {}
  }

  protected readonly agentActivity = new BrowserAgentActivity({
    pageIdForGuest: (guestWebContentsId) =>
      this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId),
    rendererForPage: (browserPageId) => this.resolveRendererForBrowserTab(browserPageId),
    worktreeForPage: (browserPageId) => this.worktreeIdByTabId.get(browserPageId) ?? null,
    onPageActiveChanged: (browserPageId) => {
      const guestId =
        this.webContentsIdByTabId.get(browserPageId) ?? browserPopupPageWebContentsId(browserPageId)
      const worktreeId = this.worktreeIdByTabId.get(browserPageId)
      if (guestId !== null && worktreeId && this.isListedAsServerPage(guestId)) {
        this.notifyWorktreeBrowserGuestStateChanged(worktreeId)
      }
    }
  })

  protected readonly pageEvents = new BrowserPageEvents()

  /** Tabs requested, popup outcomes and downloads attributed to the page, as they happen. */
  observePageEvents(
    browserPageId: string,
    listener: (event: BrowserPageEvent) => void
  ): () => void {
    return this.pageEvents.observe(browserPageId, listener)
  }

  /** Holds the page's agent marking for one queued command, from queueing until it settles. */
  beginAgentCommand(browserPageId: string): AgentCommandLease {
    const lease = this.agentActivity.beginCommand(browserPageId)
    if (!lease.agent) {
      return lease
    }
    this.leadAgentOnPage(browserPageId)
    return {
      ...lease,
      run: (execute) =>
        lease.run(() => {
          this.leadAgentOnPage(browserPageId)
          return execute()
        })
    }
  }

  private leadAgentOnPage(browserPageId: string): void {
    const guestId =
      this.webContentsIdByTabId.get(browserPageId) ?? browserPopupPageWebContentsId(browserPageId)
    if (guestId !== null) {
      this.leadAgent(resolveBrowserRouteGuestPopupOpener(guestId) ?? guestId)
      const root = this.resolvePopupOwnerContext(guestId)
      const rootGuest = root && webContents.fromId(root.rootGuestWebContentsId)
      if (rootGuest) {
        withdrawBrowserPrintCredit(rootGuest)
      }
    }
  }

  private leadAgent(guestId: number): void {
    if (this.policyAttachedGuestIds.has(guestId) && !this.agentLedGuestIds.has(guestId)) {
      this.agentLedGuestIds.add(guestId)
      this.agentLeadListener?.(guestId, true)
    }
  }

  setAgentLeadListener(listener: (guestId: number, led: boolean) => void): void {
    this.agentLeadListener = listener
  }

  releaseAgentLead(guestId: number): void {
    if (this.agentLedGuestIds.delete(guestId)) {
      this.agentLeadListener?.(guestId, false)
    }
  }

  protected inheritAgentLead(openerId: number, popupId: number): void {
    if (this.isAgentLedGuest(openerId)) {
      this.leadAgent(popupId)
    }
  }

  isAgentLedGuest(guestId: number): boolean {
    return this.agentLedGuestIds.has(resolveBrowserRouteGuestPopupOpener(guestId) ?? guestId)
  }

  isAgentCommandShownHere(guestId: number): boolean {
    const tabId = this.resolveBrowserTabIdForGuestWebContentsId(guestId)
    const routeGuestId = resolveBrowserRouteGuestPopupOpener(guestId) ?? guestId
    return Boolean(
      tabId &&
      !this.offscreenGuestIds.has(routeGuestId) &&
      this.resolveRendererForBrowserTab(tabId) &&
      this.agentActivity.isExecuting(
        this.tabIdByWebContentsId.get(guestId) ?? browserPopupPageId(guestId)
      )
    )
  }

  protected resolvePrintCreditTarget(
    guestId: number
  ): { root: Electron.WebContents; printable: boolean } | null {
    const owner = this.resolvePopupOwnerContext(guestId)
    if (!owner || !this.isListedAsServerPage(guestId)) {
      return null
    }
    const root = webContents.fromId(owner.rootGuestWebContentsId)
    return root ? { root, printable: !this.agentExecutingInPrintTab(owner.browserTabId) } : null
  }

  private agentExecutingInPrintTab(tabId: string): boolean {
    if (this.agentActivity.isExecuting(tabId)) {
      return true
    }
    for (const [guestId, owner] of this.popupOwnerContextByGuestId) {
      if (
        owner.browserTabId === tabId &&
        this.agentActivity.isExecuting(browserPopupPageId(guestId))
      ) {
        return true
      }
    }
    const rootGuestId = this.webContentsIdByTabId.get(tabId)
    for (const guestId of listBrowserRouteGuestPopups()) {
      if (
        resolveBrowserRouteGuestPopupOpener(guestId) === rootGuestId &&
        this.agentActivity.isExecuting(browserPopupPageId(guestId))
      ) {
        return true
      }
    }
    return false
  }

  reportHeldPrint(guestId: number, frame: Electron.WebFrameMain | null): void {
    const owner = this.resolvePopupOwnerContext(guestId)
    if (
      frame &&
      owner &&
      this.isListedAsServerPage(guestId) &&
      !this.agentExecutingInPrintTab(owner.browserTabId)
    ) {
      const root = webContents.fromId(owner.rootGuestWebContentsId)
      const deviceId = root && browserViewerWithPrintCredit(root)
      if (deviceId) {
        const receivers = new Set([guestId, owner.rootGuestWebContentsId])
        for (const [id, popup] of this.popupOwnerContextByGuestId) {
          if (popup.rootGuestWebContentsId === owner.rootGuestWebContentsId) {
            receivers.add(id)
          }
        }
        for (const id of listBrowserRouteGuestPopups()) {
          if (resolveBrowserRouteGuestPopupOpener(id) === owner.rootGuestWebContentsId) {
            receivers.add(id)
          }
        }
        if (
          printForBrowserViewer(
            guestId,
            frame,
            deviceId,
            webContents.fromId(guestId)?.getTitle() ?? '',
            receivers
          )
        ) {
          return
        }
      }
    }
    if (!this.isAgentLedGuest(guestId)) {
      return
    }
    const tabId = owner?.browserTabId
    const pageId = this.tabIdByWebContentsId.get(guestId) ?? browserPopupPageId(guestId)
    const origin = frame?.origin ?? ''
    this.pageEvents.emit(pageId, { kind: 'print', origin })
    if (tabId && tabId !== pageId) {
      this.pageEvents.emit(tabId, { kind: 'print', origin })
    }
  }

  handOverAgentActivity(fromPageId: string, toPageId: string): void {
    this.agentActivity.handOver(fromPageId, toPageId)
  }

  resumeAgentActivity(browserPageId: string): void {
    this.agentActivity.resume(browserPageId)
  }

  /** The page shows "An agent is using this page": a command is queued or one settled within the idle window. */
  isAgentUsingPage(browserPageId: string): boolean {
    return this.agentActivity.isActive(browserPageId)
  }

  endAgentCommandsFromHost(targetId: string): void {
    this.agentActivity.endForController(targetId)
  }

  watchAgentCursor(
    browserPageId: string,
    listener: Parameters<BrowserAgentActivity['watchCursor']>[1]
  ): () => void {
    return this.agentActivity.watchCursor(browserPageId, listener)
  }

  // Show the agent's pointer landing before the input it precedes reaches the page.
  showAgentPointer(guest: Electron.WebContents, input: AgentPointerInput): Promise<void> {
    return this.agentActivity.showPointer(guest, input)
  }

  // Why: only pixel capture needs a drawn guest. One-way so a minimized or throttled desktop renderer
  // can't stall the capture; the capture itself retries until the page produces a frame.
  holdPaintForCapture(guestWebContentsId: number): () => void {
    const releaseGuestThrottle = this.holdGuestActive(guestWebContentsId)
    const browserPageId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    const renderer = browserPageId ? this.resolveRendererForBrowserTab(browserPageId) : null
    if (!browserPageId || !renderer || renderer.isDestroyed()) {
      return releaseGuestThrottle
    }
    let pageHolds = this.capturePaintHolds.get(renderer)
    if (!pageHolds) {
      pageHolds = new Map()
      this.capturePaintHolds.set(renderer, pageHolds)
    }
    const holds = pageHolds.get(browserPageId) ?? 0
    pageHolds.set(browserPageId, holds + 1)
    if (holds === 0) {
      sendPaintHold(renderer, browserPageId, true)
    }
    // Why: a throttled renderer applies the parking change late, which every retry would pay for.
    let releaseThrottle = (): void => {}
    let released = false
    const release = (): void => {
      if (released) {
        return
      }
      released = true
      const remaining = (pageHolds.get(browserPageId) ?? 1) - 1
      if (remaining > 0) {
        pageHolds.set(browserPageId, remaining)
      } else {
        pageHolds.delete(browserPageId)
        if (pageHolds.size === 0) {
          this.capturePaintHolds.delete(renderer)
        }
        sendPaintHold(renderer, browserPageId, false)
      }
      releaseThrottle()
      releaseGuestThrottle()
    }
    try {
      // Lift throttling so capture retries do not wait on delayed parking changes.
      releaseThrottle = rendererPublicationThrottle.acquire(renderer)
    } catch (error) {
      release()
      throw error
    }
    return release
  }

  // Why: an agent press moves Chromium focus into the guest; its pane puts the user's focus back.
  guardUserFocusForAgentInput(guestWebContentsId: number): Promise<() => void> {
    const browserPageId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    const renderer = browserPageId ? this.resolveRendererForBrowserTab(browserPageId) : null
    if (!browserPageId || !renderer || renderer.isDestroyed()) {
      return Promise.reject(focusGuardUnavailableError())
    }
    return guardPaneFocusForAgentInput(renderer, browserPageId)
  }
}

// A paint hint must not fail the capture or command it accompanies; disposed frames throw.
function sendPaintHold(renderer: Electron.WebContents, browserPageId: string, held: boolean): void {
  if (renderer.isDestroyed()) {
    return
  }
  try {
    renderer.send('browser:capturePaintHold', { browserPageId, held })
  } catch {}
}
