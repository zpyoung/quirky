import type { WebContents } from 'electron'
import { BrowserError } from './cdp-bridge'
import { acquireElectronDebugger, type ElectronDebuggerLease } from './electron-debugger-lease'
import { createBrowserScreencastMessageHandler } from './browser-screencast-cdp-events'
import { sendDebuggerCommand } from './browser-screencast-debugger-command'
import { createBrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import { createBrowserScreencastFramePacer } from './browser-screencast-frame-pacer'
import { createBrowserScreencastSnapshotCapture } from './browser-screencast-snapshot-capture'
import {
  answerBrowserJavaScriptDialog,
  getBrowserJavaScriptDialog
} from './browser-javascript-dialogs'
import {
  clampScreencastViewportToGuestView,
  isEmbedderSizedScreencastGuest,
  readScreencastGuestViewSize,
  type BrowserScreencastGuestViewSize
} from './browser-screencast-guest-view-limit'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastOptions,
  BrowserScreencastSession,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'

// Why: long enough for a slow first paint, short enough that a frameless viewer is told soon.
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
  // Serializes viewport and frame-budget changes against the snapshot capture they trigger.
  let pendingUpdate = Promise.resolve()
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const isClosed = (): boolean => closed
  const isStopping = (): boolean => stopping

  // Why: `options` carries what is emulated; the client's own request is kept apart so the guest
  // view limit can shrink it and later give the size back when the guest grows.
  const embedderSizedGuest = isEmbedderSizedScreencastGuest(webContents)
  let requestedViewport: BrowserScreencastViewport = {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    deviceScaleFactor: options.deviceScaleFactor,
    mobile: options.mobile
  }
  let guestViewSize: BrowserScreencastGuestViewSize | null = null
  // Bumped when the emulated size changes; caught up once a device-metrics write at it lands.
  let emulationGeneration = 0
  let appliedEmulationGeneration = 0
  const applyEffectiveViewport = (): boolean => {
    const next = clampScreencastViewportToGuestView(requestedViewport, guestViewSize)
    const changed =
      next.viewportWidth !== options.viewportWidth ||
      next.viewportHeight !== options.viewportHeight ||
      next.deviceScaleFactor !== options.deviceScaleFactor ||
      next.mobile !== options.mobile
    Object.assign(options, next)
    if (changed) {
      emulationGeneration += 1
      framePacer.invalidateDuplicateCache()
    }
    return changed
  }

  const deviceMetrics = createBrowserScreencastDeviceMetrics(webContents, dbg, options)
  const framePacer = createBrowserScreencastFramePacer({
    dbg,
    options,
    isClosed,
    isStopping,
    readZoomFactor: () =>
      webContents.isDestroyed() || deviceMetrics.emulatesMobile() ? 1 : webContents.getZoomFactor()
  })
  const snapshotCapture = createBrowserScreencastSnapshotCapture({
    webContents,
    dbg,
    options,
    isClosed,
    isStopping,
    getSeq: framePacer.getSeq,
    queueFrame: framePacer.queueFrame,
    applyDeviceMetricsOverride: () => {
      const generation = emulationGeneration
      const applied = deviceMetrics.apply()
      // Why also on failure: a refused write must not hold every live frame back for good.
      // Why not awaited here: the capture behind it keeps the exact timing it had.
      const markApplied = (): void => {
        appliedEmulationGeneration = Math.max(appliedEmulationGeneration, generation)
      }
      applied.then(markApplied, markApplied)
      return applied
    }
  })
  const handleMessage = createBrowserScreencastMessageHandler({
    dbg,
    options,
    isClosed,
    isStopping,
    queueFrame: framePacer.queueFrame,
    isDuplicateRawLiveFrame: framePacer.isDuplicateRawLiveFrame,
    paceDuplicateAck: framePacer.paceDuplicateAck,
    ackScreencastFrame: framePacer.ackFrame,
    scheduleNavigationFrameCapture: snapshotCapture.scheduleNavigationFrameCapture,
    clearNavigationCaptureTimer: snapshotCapture.clearNavigationCaptureTimer,
    bumpSnapshotGeneration: snapshotCapture.bumpGeneration,
    observeGuestViewSize: (metadata) => {
      if (!embedderSizedGuest) {
        return false
      }
      const size = readScreencastGuestViewSize(metadata)
      if (size && (guestViewSize?.width !== size.width || guestViewSize.height !== size.height)) {
        guestViewSize = size
        if (applyEffectiveViewport()) {
          void reemulate().catch(() => {})
        }
      }
      // Why until applied: a queued re-emulation can wait behind a slow snapshot, and every frame
      // until the fitted metrics land is a crop of the old layout that passes the new size check.
      return appliedEmulationGeneration < emulationGeneration
    },
    openDialog: () => getBrowserJavaScriptDialog(webContents.id)
  })

  // Re-applies the emulated viewport and sends a frame at it, queued behind earlier updates.
  const reemulate = (): Promise<void> => {
    pendingUpdate = pendingUpdate
      .catch(() => {})
      .then(async () => {
        if (closed || stopping) {
          return
        }
        snapshotCapture.bumpGeneration()
        snapshotCapture.clearNavigationCaptureTimer()
        framePacer.clearPending(true)
        // Why: initialOnly skips every stream that ever emitted a frame, which would
        // leave the old device metrics applied and the new subscriber frameless.
        await snapshotCapture.emitSnapshotFrame(false)
      })
    return pendingUpdate
  }

  const startScreencast = (): Promise<unknown> =>
    sendDebuggerCommand(dbg, 'Page.startScreencast', {
      format: options.format,
      quality: options.quality,
      maxWidth: options.maxWidth,
      maxHeight: options.maxHeight,
      everyNthFrame: options.everyNthFrame
    })

  const finish = (): void => {
    if (closed) {
      return
    }
    closed = true
    snapshotCapture.clearNavigationCaptureTimer()
    framePacer.clearPending()
    dbg.removeListener('message', handleMessage as never)
    dbg.removeListener('detach', handleDetach as never)
    debuggerLease?.release()
    debuggerLease = null
    resolveDone()
  }

  const handleDetach = (): void => {
    // Why: finish first so an owner that stops the stream on this error finds it already closed.
    finish()
    options.onError?.('Browser debugger detached while streaming.')
  }

  dbg.on('message', handleMessage as never)
  dbg.on('detach', handleDetach as never)

  try {
    await sendDebuggerCommand(dbg, 'Page.enable')
    await deviceMetrics.apply()
    await startScreencast()
    pendingUpdate = snapshotCapture.emitSnapshotFrame(true)
    // Why: a page whose embedder stopped compositing never yields a frame; the owner ends on this.
    const noFrameTimer = setTimeout(() => {
      if (!closed && !stopping && framePacer.getSeq() === 0) {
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
    updateViewport: (viewport: BrowserScreencastViewport) => {
      if (!closed && !stopping) {
        requestedViewport = { ...viewport }
        applyEffectiveViewport()
      }
      return reemulate()
    },
    updateFrameBudget: (budget: BrowserScreencastFrameBudget) => {
      pendingUpdate = pendingUpdate
        .catch(() => {})
        .then(async () => {
          if (closed || stopping) {
            return
          }
          Object.assign(options, budget)
          framePacer.invalidateDuplicateCache()
          // Why: the pacer reads minFrameIntervalMs live off options, but Chromium only
          // picks up new frame caps when the screencast is restarted with them.
          await startScreencast()
        })
      return pendingUpdate
    },
    stop: () => {
      if (closed || stopping) {
        return
      }
      stopping = true
      snapshotCapture.bumpGeneration()
      snapshotCapture.clearNavigationCaptureTimer()
      framePacer.clearPending(true)
      try {
        void (async () => {
          await pendingUpdate.catch(() => {})
          // Dismiss before releasing this CDP session; a replacement may block while the dialog is open.
          answerBrowserJavaScriptDialog(webContents.id, { accept: false, promptText: '' })
          await sendDebuggerCommand(dbg, 'Page.stopScreencast').catch(() => {})
          if (deviceMetrics.isOverridden()) {
            await deviceMetrics.clear().catch(() => {})
          }
        })().finally(finish)
      } catch {
        finish()
      }
    },
    done
  }
}
