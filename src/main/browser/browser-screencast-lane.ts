import type { Debugger, WebContents } from 'electron'
import { detachQuirkyPageSession, type GuestSessionCdpSender } from './guest-frame-input-sessions'
import type { BrowserScreencastFrameMetadata } from '../../shared/browser-screencast-protocol'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import { createBrowserScreencastFrameHandler } from './browser-screencast-cdp-events'
import { createBrowserScreencastFramePacer } from './browser-screencast-frame-pacer'
import { createBrowserScreencastMotionQuality } from './browser-screencast-motion-quality'
import { createBrowserScreencastSnapshotCapture } from './browser-screencast-snapshot-capture'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastOptions,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'

type BrowserScreencastLaneDeps = {
  webContents: WebContents
  dbg: Debugger
  /** A CDP session of its own; undefined runs on the stream's session. */
  cdpSessionId: string | undefined
  options: BrowserScreencastOptions
  isStreamClosed: () => boolean
  isStreamStopping: () => boolean
  /** Runs after the stream's queued viewport and budget changes. */
  enqueue: (work: () => Promise<void>) => Promise<void>
  readZoomFactor: () => number
  applyDeviceMetricsOverride: (cancelled: () => boolean) => Promise<boolean>
  runCapture: (work: () => Promise<void>) => Promise<void>
  resizeSignal: () => AbortSignal
  observeGuestViewSize: (metadata: BrowserScreencastFrameMetadata) => boolean
  sendPageCommand: GuestSessionCdpSender
  onStopped: () => void
}

export type BrowserScreencastLaneController = {
  handle: BrowserScreencastLane
  cdpSessionId: string | undefined
  start: () => Promise<void>
  handleFrame: (params: unknown) => void
  scheduleNavigationFrameCapture: () => void
  refreshFrame: () => void
  setViewport: (viewport: BrowserScreencastViewport) => void
  getSeq: () => number
  /** The stream closed: its CDP sessions are gone, so only local state is cleared. */
  close: () => void
}

export function createBrowserScreencastLane(
  deps: BrowserScreencastLaneDeps
): BrowserScreencastLaneController {
  const { webContents, dbg, cdpSessionId, options, enqueue } = deps
  let stopping = false
  let closed = false
  const stopRequested = new AbortController()
  const isClosed = (): boolean => closed || deps.isStreamClosed()
  const isStopping = (): boolean => stopping || deps.isStreamStopping()
  const sendCommand = (method: string, params: Record<string, unknown> = {}): Promise<unknown> =>
    runDebuggerCommandWithTimeout(method, () =>
      cdpSessionId === undefined
        ? dbg.sendCommand(method, params)
        : dbg.sendCommand(method, params, cdpSessionId)
    )

  const startScreencast = (): Promise<unknown> =>
    sendCommand('Page.startScreencast', {
      format: options.format,
      quality: options.quality,
      maxWidth: options.maxWidth,
      maxHeight: options.maxHeight,
      everyNthFrame: options.everyNthFrame
    })

  const framePacer = createBrowserScreencastFramePacer({
    sendCommand,
    options,
    isClosed,
    isStopping,
    readZoomFactor: deps.readZoomFactor
  })
  const snapshotCapture = createBrowserScreencastSnapshotCapture({
    webContents,
    dbg,
    options,
    isClosed,
    isStopping,
    getSeq: framePacer.getSeq,
    queueFrame: framePacer.queueFrame,
    applyDeviceMetricsOverride: deps.applyDeviceMetricsOverride,
    runCapture: deps.runCapture,
    resizeSignal: deps.resizeSignal,
    stopSignal: stopRequested.signal
  })
  const motionQuality = createBrowserScreencastMotionQuality({
    options,
    isBacklogged: () => options.isViewerBacklogged?.() === true,
    restartScreencast: () => {
      void enqueue(async () => {
        if (!isClosed() && !isStopping()) {
          await startScreencast()
        }
      }).catch(() => {})
    },
    sendSharpFrame: () => {
      void snapshotCapture.emitStillFrame().catch(() => {})
    }
  })
  const handleFrame = createBrowserScreencastFrameHandler({
    options,
    isClosed,
    isStopping,
    queueFrame: (frame) => {
      const { imageWidth, imageHeight } = frame.metadata
      motionQuality.noteLiveFrame(
        imageWidth && imageHeight ? { width: imageWidth, height: imageHeight } : null
      )
      framePacer.queueFrame(frame)
    },
    isDuplicateRawLiveFrame: framePacer.isDuplicateRawLiveFrame,
    paceDuplicateAck: framePacer.paceDuplicateAck,
    ackScreencastFrame: framePacer.ackFrame,
    scheduleNavigationFrameCapture: snapshotCapture.scheduleNavigationFrameCapture,
    clearNavigationCaptureTimer: snapshotCapture.clearNavigationCaptureTimer,
    bumpSnapshotGeneration: snapshotCapture.bumpGeneration,
    observeGuestViewSize: deps.observeGuestViewSize
  })

  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    motionQuality.dispose()
    stopRequested.abort()
    snapshotCapture.clearNavigationCaptureTimer()
    framePacer.clearPending()
    deps.onStopped()
  }

  const handle: BrowserScreencastLane = {
    updateFrameBudget: (budget: BrowserScreencastFrameBudget) =>
      enqueue(async () => {
        if (isClosed() || isStopping()) {
          return
        }
        motionQuality.setFullBudget(budget)
        framePacer.invalidateDuplicateCache()
        // Chromium needs a restart for frame caps; the pacer reads its interval live.
        await startScreencast()
      }),
    stop: () => {
      if (isClosed() || stopping) {
        return
      }
      stopping = true
      stopRequested.abort()
      motionQuality.dispose()
      snapshotCapture.bumpGeneration()
      snapshotCapture.clearNavigationCaptureTimer()
      framePacer.clearPending(true)
      void enqueue(async () => {
        if (deps.isStreamClosed()) {
          return
        }
        // Detaching another session ends its screencast with it.
        await (cdpSessionId === undefined
          ? sendCommand('Page.stopScreencast').catch(() => {})
          : detachQuirkyPageSession(webContents, deps.sendPageCommand, cdpSessionId))
      }).finally(close)
    }
  }

  return {
    handle,
    cdpSessionId,
    start: async () => {
      await startScreencast()
      void snapshotCapture.emitSnapshotFrame(true).catch(() => {})
    },
    handleFrame,
    scheduleNavigationFrameCapture: () => snapshotCapture.scheduleNavigationFrameCapture(),
    refreshFrame: () => {
      if (isClosed() || isStopping()) {
        return
      }
      framePacer.clearPending(true)
      snapshotCapture.clearNavigationCaptureTimer()
      void snapshotCapture.emitStillFrame().catch(() => {})
    },
    setViewport: (viewport) => {
      options.viewportWidth = viewport.viewportWidth
      options.viewportHeight = viewport.viewportHeight
      options.deviceScaleFactor = viewport.deviceScaleFactor
      options.mobile = viewport.mobile
      framePacer.invalidateDuplicateCache()
    },
    getSeq: framePacer.getSeq,
    close
  }
}
