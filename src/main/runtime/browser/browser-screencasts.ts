import type { BrowserScreencastResult } from '../../../shared/runtime-types'
import { BrowserError } from '../../browser/browser-error'
import { randomUUID } from 'node:crypto'
import { startBrowserScreencast } from '../../browser/browser-screencast-stream'
import { watchGuestPointer } from '../../browser/browser-guest-pointer-watch'
import { askScreencastViewerPagePrompts } from './browser-screencast-page-prompts'
import { watchInjectedGuestContextMenus } from '../../browser/browser-guest-context-menu-target'
import { attachScreencastBrowserFileViewer } from './browser-screencast-file-viewer'
import { addBrowserPrintViewer } from '../../browser/browser-print-viewers'
import { watchScreencastDownloads } from './browser-screencast-downloads'
import type { RuntimeCapability } from '../../../shared/protocol-version'
import { browserManager } from '../../browser/browser-manager'
import { rendererPublicationThrottle } from '../../window/renderer-publication-throttle'
import { mintBrowserScreencastSubscriptionId } from '../browser-screencast-subscription-id'
import {
  cancelScreencastSubscriberFrameRetry,
  deliverScreencastSubscriberFrame
} from '../browser-screencast-subscriber-frame-delivery'
import {
  INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
  screencastSubscriberIsGhost
} from '../browser-screencast-ghost-subscriber-eviction'
import { isRemoteRuntimeBinaryFrameWithinLimit } from '../../../shared/remote-runtime-memory-limits'
import type { BrowserScreencastSession } from '../../browser/browser-screencast-stream-types'
import type { RpcBinarySender } from '../rpc/rpc-binary-sender'
import { getRuntimeDesktopSurface } from '../runtime-desktop-surface'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'
import type { RuntimeBrowserTabCatalog } from './browser-tab-catalog'
import {
  applySharedScreencastFrameBudget,
  normalizeScreencastViewport,
  normalizeScreencastFrameBudget,
  hasScreencastViewportSize
} from './browser-screencast-budget'
import type {
  BrowserScreencastParams,
  BrowserScreencastStartResult,
  ActiveBrowserScreencastSubscriber,
  ActiveBrowserScreencastPage
} from './browser-screencast-contracts'

const SCREEN_LOCKED_NOTICE = 'The host screen is locked. Unlock it, then reconnect to the page.'
const DISPLAY_ASLEEP_NOTICE = 'The host sent no frames. Its display may be asleep.'

export class RuntimeBrowserScreencasts {
  private readonly activeScreencastsByPageId = new Map<string, ActiveBrowserScreencastPage>()

  constructor(
    private readonly host: Pick<RuntimeBrowserCommandHost, 'getAvailableAuthoritativeWindow'>,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'resolveBrowserCommandTarget' | 'resolveBrowserPageWebContents'
    >,
    private readonly catalog: Pick<
      RuntimeBrowserTabCatalog,
      'resolveClientHostedBrowserPage' | 'describeBrowserTab'
    >
  ) {}

  async browserScreencast(
    params: BrowserScreencastParams,
    stream: {
      sendBinary: RpcBinarySender
      emit?: (event: BrowserScreencastResult) => void
      pairedDeviceId?: string
      clientKind?: 'mobile' | 'runtime'
      clientCapabilities?: readonly RuntimeCapability[]
      canTransferFiles?: (browserPageId: string) => boolean
    }
  ): Promise<BrowserScreencastStartResult> {
    if (await this.catalog.resolveClientHostedBrowserPage(params)) {
      throw new BrowserError(
        'browser_error',
        'Client-hosted browser pages do not support server screencast.'
      )
    }
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const { browserPageId, webContents: guest } = this.targets.resolveBrowserPageWebContents(
      target.worktreeId,
      target.browserPageId
    )
    const subscriptionId = mintBrowserScreencastSubscriptionId(browserPageId, randomUUID())
    const viewport = normalizeScreencastViewport(params)
    const budget = normalizeScreencastFrameBudget(params)
    let resolveSubscriberDone!: () => void
    const subscriberDone = new Promise<void>((resolve) => {
      resolveSubscriberDone = resolve
    })
    let createdPageStream = false
    let active = this.activeScreencastsByPageId.get(browserPageId)
    while (active?.stopping) {
      const stopping = active
      await stopping.started.then(
        (session) => session.done,
        () => undefined
      )
      active = this.activeScreencastsByPageId.get(browserPageId)
    }
    if (!active) {
      createdPageStream = true
      const subscribers = new Map<string, ActiveBrowserScreencastSubscriber>()
      const pendingRecord: Omit<ActiveBrowserScreencastPage, 'started'> = {
        format: params.format,
        session: null,
        stopping: false,
        subscribers,
        viewportOwnerSubscriptionId: null,
        appliedBudget: budget,
        lastFrame: null
      }
      // Why: guest frames come from the window's compositor, which a throttled hidden window stops.
      const win = this.host.getAvailableAuthoritativeWindow()
      const releaseThrottle = win ? rendererPublicationThrottle.acquire(win.webContents) : () => {}
      const desktop = win && guest.getType() === 'webview' ? getRuntimeDesktopSurface() : null
      const failStream = (message: string): void => {
        if (pendingRecord.stopping) {
          return
        }
        pendingRecord.stopping = true
        for (const subscriber of pendingRecord.subscribers.values()) {
          subscriber.emit?.({ type: 'error', message })
        }
        pendingRecord.session?.stop()
      }
      const releaseDisplay = desktop?.holdBrowserStreamDisplayAwake?.()
      const stopWatchingLock = desktop?.onBrowserStreamScreenLocked?.(() =>
        failStream(SCREEN_LOCKED_NOTICE)
      )
      // Why: on the active tab the guest is the widget a cover hides, and its attach-time unthrottle can predate it.
      const releaseGuestThrottle = rendererPublicationThrottle.acquire(guest)
      const started = startBrowserScreencast(guest, {
        format: params.format,
        ...budget,
        ...viewport,
        holdPaint: () => browserManager.holdPaintForCapture(guest.id),
        onFrame: (bytes) => {
          pendingRecord.lastFrame = isRemoteRuntimeBinaryFrameWithinLimit(bytes) ? bytes : null
          const ghosts: string[] = []
          for (const [subscriptionId, subscriber] of pendingRecord.subscribers) {
            // A slow viewer drops this frame without stalling every other viewer.
            deliverScreencastSubscriberFrame(subscriber, bytes)
            if (screencastSubscriberIsGhost(subscriber.delivery)) {
              ghosts.push(subscriptionId)
            }
          }
          // Evicting after the fan-out keeps a teardown that stops the session from cutting the
          // remaining viewers out of this frame.
          for (const subscriptionId of ghosts) {
            if (pendingRecord.session) {
              this.leaveScreencastSubscriber(pendingRecord, subscriptionId, pendingRecord.session)
            }
          }
          return true
        },
        onEvent: (event) => {
          for (const subscriber of pendingRecord.subscribers.values()) {
            subscriber.emit?.(event)
          }
        },
        onError: failStream,
        noFrameMessage: () => {
          const screen = desktop?.readBrowserStreamScreenState?.()
          return screen === 'locked'
            ? SCREEN_LOCKED_NOTICE
            : screen === 'idle'
              ? DISPLAY_ASLEEP_NOTICE
              : undefined
        }
      })
      const record: ActiveBrowserScreencastPage = Object.assign(pendingRecord, { started })
      active = record
      this.activeScreencastsByPageId.set(browserPageId, record)
      void record.started
        .then((session) => {
          record.session = session
          if (record.stopping) {
            session.stop()
          }
          return session.done
        })
        .finally(() => {
          releaseGuestThrottle()
          releaseThrottle()
          releaseDisplay?.()
          stopWatchingLock?.()
          if (this.activeScreencastsByPageId.get(browserPageId) === record) {
            this.activeScreencastsByPageId.delete(browserPageId)
          }
          pendingRecord.stopContextMenuWatch?.()
          for (const subscriber of pendingRecord.subscribers.values()) {
            cancelScreencastSubscriberFrameRetry(subscriber)
            subscriber.stopObservingDownloads?.()
            subscriber.stopViewerEvents?.()
            subscriber.resolveDone()
          }
          pendingRecord.subscribers.clear()
          pendingRecord.lastFrame = null
        })
        .catch(() => {})
    }
    const subscriber: ActiveBrowserScreencastSubscriber = {
      sendBinary: stream.sendBinary,
      emit: stream.emit,
      done: subscriberDone,
      resolveDone: resolveSubscriberDone,
      viewport,
      budget,
      pendingFrame: null,
      pendingFrameRetry: null,
      pairedDeviceId: stream.pairedDeviceId,
      stopObservingDownloads:
        params.downloads === 1 && stream.emit
          ? watchScreencastDownloads(
              browserPageId,
              stream.emit,
              params.downloadCopyStreams === 1 &&
                stream.clientKind === 'runtime' &&
                browserManager.isListedAsServerPage(guest.id)
                ? stream.pairedDeviceId
                : undefined
            )
          : undefined,
      ...(params.contextMenus === 1 && stream.pairedDeviceId ? { takesContextMenus: true } : {}),
      delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY
    }
    active.subscribers.set(subscriptionId, subscriber)
    // Why: normalizeScreencastViewport keeps undefined dimensions, so a sizeless
    // subscriber taking ownership would clear the emulation for every viewer.
    if (hasScreencastViewportSize(viewport)) {
      active.viewportOwnerSubscriptionId = subscriptionId
    }
    let session: BrowserScreencastSession
    try {
      session = await active.started
    } catch (error) {
      active.subscribers.get(subscriptionId)?.stopObservingDownloads?.()
      active.subscribers.delete(subscriptionId)
      resolveSubscriberDone()
      throw error
    }
    try {
      if (!createdPageStream) {
        const ownsViewport = active.viewportOwnerSubscriptionId === subscriptionId
        if (ownsViewport) {
          await session.updateViewport(viewport)
        }
        await applySharedScreencastFrameBudget(active, session)
        if (
          !ownsViewport &&
          !active.stopping &&
          active.subscribers.has(subscriptionId) &&
          !subscriber.delivery.hasDeliveredFrame &&
          subscriber.pendingFrame === null &&
          active.lastFrame !== null
        ) {
          deliverScreencastSubscriberFrame(subscriber, active.lastFrame)
        }
      }
    } catch (error) {
      this.leaveScreencastSubscriber(active, subscriptionId, session)
      throw error
    }
    // Why: a device that force-quit and reconnected arrives on a fresh socket, so the
    // connection-keyed replacement upstream cannot see its old subscription. Run this after the
    // joiner has fully joined — the page then never empties mid-replacement and stops the stream.
    if (stream.pairedDeviceId !== undefined && active.subscribers.has(subscriptionId)) {
      for (const [candidateId, candidate] of active.subscribers) {
        if (candidateId === subscriptionId) {
          break
        }
        if (candidate.pairedDeviceId === stream.pairedDeviceId) {
          this.leaveScreencastSubscriber(active, candidateId, session)
        }
      }
    }
    return {
      subscriptionId,
      startViewerEvents: () => {
        const subscriber = active.subscribers.get(subscriptionId)
        const emit = stream.emit
        if (!subscriber || !emit || subscriber.stopViewerEvents) {
          return
        }
        const stopPrompts = askScreencastViewerPagePrompts(guest.id, params.pagePrompts, stream)
        const stopCursor =
          params.agentCursor === 1
            ? browserManager.watchAgentCursor(browserPageId, (point) =>
                emit({ type: 'agentCursor', point })
              )
            : undefined
        if (subscriber.takesContextMenus && !active.stopContextMenuWatch) {
          active.stopContextMenuWatch = watchInjectedGuestContextMenus(
            guest,
            (request, menu, deviceId) => {
              const viewer = active.subscribers.get(request.subscriptionId)
              if (viewer?.takesContextMenus && deviceId && deviceId === viewer.pairedDeviceId) {
                viewer.emit?.({ type: 'contextMenu', requestId: request.requestId, menu })
              }
            }
          )
        }
        const stopPointer =
          params.pointerEvents === 1
            ? watchGuestPointer(guest, (pointer) => emit({ type: 'pointer', pointer }))
            : undefined
        const canTransferFiles = stream.canTransferFiles
        const stopFileViewer =
          params.fileTransfers === 1 && canTransferFiles
            ? attachScreencastBrowserFileViewer(guest, browserPageId, subscriptionId, 1, {
                ...stream,
                canTransferFiles: (pageId) => {
                  if (!canTransferFiles(pageId)) {
                    return false
                  }
                  try {
                    return (
                      this.targets.resolveBrowserPageWebContents(target.worktreeId, pageId)
                        .webContents === guest
                    )
                  } catch {
                    return false
                  }
                }
              })
            : undefined
        const stopPrintViewer =
          params.prints === 1 && stream.clientKind === 'runtime' && stream.pairedDeviceId
            ? addBrowserPrintViewer(guest.id, { deviceId: stream.pairedDeviceId, emit })
            : undefined
        if (stopPrompts || stopCursor || stopPointer || stopFileViewer || stopPrintViewer) {
          subscriber.stopViewerEvents = () => {
            stopPrompts?.()
            stopCursor?.()
            stopPointer?.()
            stopFileViewer?.()
            stopPrintViewer?.()
          }
        }
      },
      // Why: the frame the pre-ready gate refused goes out with ready, not a retry tick later.
      flushPendingFrame: () => {
        const subscriber = active.subscribers.get(subscriptionId)
        const bytes = subscriber?.pendingFrame
        if (!subscriber || !bytes) {
          return
        }
        // The replay is this subscriber's first chance to reach its socket, so it is also where
        // an eviction-eligible delivery history starts.
        deliverScreencastSubscriberFrame(subscriber, bytes)
      },
      session: {
        done: subscriberDone,
        stop: () => this.leaveScreencastSubscriber(active, subscriptionId, session),
        updateViewport: session.updateViewport
      },
      ready: {
        type: 'ready',
        subscriptionId,
        browserPageId,
        format: active.format,
        tab: this.catalog.describeBrowserTab(browserPageId, target.worktreeId),
        ...(params.contextMenus === 1 && stream.emit && stream.pairedDeviceId
          ? { contextMenus: true }
          : {})
      }
    }
  }

  // Explicit stops, ghost eviction and reconnect replacement must share the same teardown.
  private leaveScreencastSubscriber(
    active: Pick<
      ActiveBrowserScreencastPage,
      | 'subscribers'
      | 'viewportOwnerSubscriptionId'
      | 'stopping'
      | 'appliedBudget'
      | 'stopContextMenuWatch'
    >,
    subscriptionId: string,
    session: BrowserScreencastSession
  ): void {
    const subscriber = active.subscribers.get(subscriptionId)
    if (!subscriber) {
      return
    }
    active.subscribers.delete(subscriptionId)
    cancelScreencastSubscriberFrameRetry(subscriber)
    subscriber.stopObservingDownloads?.()
    if (subscriber.takesContextMenus && active.stopContextMenuWatch) {
      let hasContextViewer = false
      for (const viewer of active.subscribers.values()) {
        if (viewer.takesContextMenus) {
          hasContextViewer = true
          break
        }
      }
      if (!hasContextViewer) {
        active.stopContextMenuWatch()
        active.stopContextMenuWatch = undefined
      }
    }
    subscriber.stopViewerEvents?.()
    subscriber.resolveDone()
    if (active.viewportOwnerSubscriptionId === subscriptionId) {
      const fallback = Array.from(active.subscribers.entries()).findLast(([, candidate]) =>
        hasScreencastViewportSize(candidate.viewport)
      )
      active.viewportOwnerSubscriptionId = fallback?.[0] ?? null
      if (fallback) {
        void session.updateViewport(fallback[1].viewport).catch(() => {})
      }
    }
    if (active.subscribers.size === 0) {
      active.stopping = true
      session.stop()
      return
    }
    // Why: a departed subscriber's caps would otherwise pin the shared stream for
    // the rest of its life, long after the client that asked for them is gone.
    void applySharedScreencastFrameBudget(active, session).catch(() => {})
  }
}
