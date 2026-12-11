import type { WebContents } from 'electron'
import { BrowserError } from './browser-error'
import { acquireElectronDebugger, type ElectronDebuggerLease } from './electron-debugger-lease'
import { createBrowserScreencastPageEventHandler } from './browser-screencast-cdp-events'
import {
  runDebuggerCommandWithTimeout,
  sendDebuggerCommand
} from './browser-screencast-debugger-command'
import { createBrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import {
  createBrowserScreencastLane,
  type BrowserScreencastLaneController
} from './browser-screencast-lane'
import {
  attachQuirkyPageSession,
  detachQuirkyPageSession,
  releaseQuirkyPageSession
} from './guest-frame-input-sessions'
import { isOffscreenBrowserGuest } from './offscreen-page-viewport-capture-gate'
import { sendGuestCdpCommand } from './guest-cdp-command'
import {
  answerBrowserJavaScriptDialog,
  getBrowserJavaScriptDialog
} from './browser-javascript-dialogs'
import {
  createBrowserScreencastEmulatedViewport,
  createScreencastViewportScheduler
} from './browser-screencast-emulated-viewport'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastLaneViewers,
  BrowserScreencastOptions,
  BrowserScreencastSession,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'

const NO_FRAME_TIMEOUT_MS = 10_000

export async function startBrowserScreencast(
  webContents: WebContents,
  options: BrowserScreencastOptions
): Promise<BrowserScreencastSession> {
  if (webContents.isDestroyed()) {
    throw new BrowserError('browser_tab_not_found', 'Browser tab is no longer available')
  }

  const dbg = webContents.debugger
  let debuggerLease: ElectronDebuggerLease | null = null
  try {
    debuggerLease = acquireElectronDebugger(webContents)
  } catch {
    throw new BrowserError(
      'browser_error',
      'Could not attach debugger. DevTools may already be open for this tab.'
    )
  }

  let closed = false
  let stopping = false
  let resolveDone!: () => void
  // Keep fallback screenshots out of the control queue; native offscreen writes use the page gate.
  let pendingUpdate = Promise.resolve()
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const isClosed = (): boolean => closed
  const isStopping = (): boolean => stopping
  // Each lane encodes the page at its own budget; the stream's own session serves one of them.
  const lanes = new Set<BrowserScreencastLaneController>()

  const deviceMetrics = createBrowserScreencastDeviceMetrics(webContents, dbg)
  const readZoomFactor = (): number =>
    webContents.isDestroyed() || deviceMetrics.emulatesMobile() ? 1 : webContents.getZoomFactor()
  const viewport = createBrowserScreencastEmulatedViewport({
    webContents,
    initialViewport: {
      viewportWidth: options.viewportWidth,
      viewportHeight: options.viewportHeight,
      deviceScaleFactor: options.deviceScaleFactor,
      mobile: options.mobile
    },
    deviceMetrics,
    onViewport: (next) => {
      for (const lane of lanes) {
        lane.setViewport(next)
      }
    },
    reemulate: () => viewportScheduler.reemulate()
  })
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = pendingUpdate.then(work, work)
    pendingUpdate = next.then(
      () => {},
      () => {}
    )
    return next
  }
  let pendingCapture = Promise.resolve()
  const runCapture = (work: () => Promise<void>): Promise<void> => {
    const next = pendingCapture.then(work, work)
    pendingCapture = next.catch(() => {})
    return next
  }
  const isInactive = (): boolean => closed || stopping
  const viewportScheduler = createScreencastViewportScheduler({
    enqueue,
    stopping: isInactive,
    apply: viewport.apply,
    refreshFrames: () => {
      for (const lane of lanes) {
        lane.refreshFrame()
      }
    }
  })

  const createLane = (
    cdpSessionId: string | undefined,
    budget: BrowserScreencastFrameBudget,
    viewers: BrowserScreencastLaneViewers
  ): BrowserScreencastLaneController => {
    const lane = createBrowserScreencastLane({
      webContents,
      dbg,
      cdpSessionId,
      options: {
        ...options,
        ...budget,
        ...viewers,
        viewportWidth: undefined,
        viewportHeight: undefined,
        deviceScaleFactor: undefined,
        mobile: undefined,
        ...viewport.getAppliedViewport()
      },
      isStreamClosed: isClosed,
      isStreamStopping: isStopping,
      enqueue,
      readZoomFactor,
      applyDeviceMetricsOverride: (cancelled) => enqueue(() => viewport.apply(cancelled)),
      runCapture,
      resizeSignal: viewportScheduler.signal,
      observeGuestViewSize: viewport.observeGuestViewSize,
      sendPageCommand,
      onStopped: () => {
        lanes.delete(lane)
        if (cdpSessionId !== undefined) {
          releaseQuirkyPageSession(webContents, cdpSessionId)
        }
      }
    })
    lanes.add(lane)
    return lane
  }
  const sendPageCommand = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> =>
    runDebuggerCommandWithTimeout(method, () =>
      sendGuestCdpCommand(webContents, method, params, sessionId)
    )
  const rootLaneIsFree = (): boolean => {
    for (const lane of lanes) {
      if (lane.cdpSessionId === undefined) {
        return false
      }
    }
    return true
  }
  const openLane = async (
    budget: BrowserScreencastFrameBudget,
    viewers: BrowserScreencastLaneViewers
  ): Promise<BrowserScreencastLane> => {
    return enqueue(async () => {
      if (closed || stopping) {
        throw new BrowserError('browser_error', 'Browser stream ended.')
      }
      const cdpSessionId = rootLaneIsFree()
        ? undefined
        : await attachQuirkyPageSession(webContents, (method, params, sessionId) =>
            sendGuestCdpCommand(webContents, method, params, sessionId)
          )
      if (cdpSessionId !== undefined && (closed || stopping)) {
        // Stop already ended the lanes it knew of; this session would outlive the stream.
        await detachQuirkyPageSession(webContents, sendPageCommand, cdpSessionId)
        throw new BrowserError('browser_error', 'Browser stream ended.')
      }
      const opened = createLane(cdpSessionId, budget, viewers)
      try {
        await opened.start()
      } catch (error) {
        opened.handle.stop()
        throw error
      }
      // A stop during start already queued this lane's teardown.
      if (closed || stopping) {
        throw new BrowserError('browser_error', 'Browser stream ended.')
      }
      return opened.handle
    })
  }

  const firstLane = createLane(undefined, options, {
    onFrame: options.onFrame,
    isViewerBacklogged: options.isViewerBacklogged
  })
  const handlePageEvent = createBrowserScreencastPageEventHandler({
    options,
    isClosed,
    isStopping,
    scheduleNavigationFrameCapture: () => {
      deviceMetrics.invalidate()
      for (const lane of lanes) {
        lane.scheduleNavigationFrameCapture()
      }
    },
    openDialog: () => getBrowserJavaScriptDialog(webContents.id),
    scopedDialogs: isOffscreenBrowserGuest(webContents)
  })
  const handleMessage = (
    _event: unknown,
    method: string,
    params: unknown,
    sessionId?: string
  ): void => {
    if (method === 'Page.screencastFrame') {
      // Electron reports the stream's own session as an empty id.
      const laneSessionId = sessionId || undefined
      for (const lane of lanes) {
        if (lane.cdpSessionId === laneSessionId) {
          lane.handleFrame(params)
          return
        }
      }
      return
    }
    if (!sessionId) {
      handlePageEvent(method, params)
    }
  }

  const finish = (): void => {
    if (closed) {
      return
    }
    closed = true
    deviceMetrics.dispose()
    for (const lane of lanes) {
      lane.close()
    }
    dbg.removeListener('message', handleMessage as never)
    dbg.removeListener('detach', handleDetach as never)
    debuggerLease?.release()
    debuggerLease = null
    resolveDone()
  }

  const handleDetach = (): void => {
    // Close before notifying owners that may call stop in response.
    finish()
    options.onError?.('Browser debugger detached while streaming.')
  }

  dbg.on('message', handleMessage as never)
  dbg.on('detach', handleDetach as never)

  try {
    const setup = await Promise.allSettled([
      sendDebuggerCommand(dbg, 'Page.enable'),
      viewport.apply(isInactive, 3)
    ])
    for (const result of setup) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
    await firstLane.start()
    // Hidden embedders may stop compositing without producing a frame.
    const noFrameTimer = setTimeout(() => {
      if (
        !closed &&
        !stopping &&
        firstLane.getSeq() === 0 &&
        ![...lanes].some((lane) => lane.getSeq() > 0)
      ) {
        options.onError?.(options.noFrameMessage?.() ?? 'Browser stream timed out.')
      }
    }, NO_FRAME_TIMEOUT_MS)
    void done.then(() => clearTimeout(noFrameTimer))
  } catch (error) {
    if (deviceMetrics.isOverridden()) {
      await deviceMetrics.clear().catch(() => {})
    }
    finish()
    throw new BrowserError(
      'browser_error',
      error instanceof Error ? error.message : 'Failed to start browser screencast.'
    )
  }

  return {
    updateViewport: (requested: BrowserScreencastViewport) => {
      if (isInactive()) {
        return Promise.resolve()
      }
      viewport.request(requested)
      return viewportScheduler.reemulate()
    },
    isViewportApplied: viewport.isApplied,
    firstLane: firstLane.handle,
    openLane,
    stop: () => {
      if (closed || stopping) {
        return
      }
      stopping = true
      answerBrowserJavaScriptDialog(webContents.id, { accept: false, promptText: '' })
      for (const lane of lanes) {
        lane.handle.stop()
      }
      void enqueue(async () => {
        if (deviceMetrics.isOverridden()) {
          await deviceMetrics.clear().catch(() => {})
        }
      }).finally(finish)
    },
    done
  }
}
