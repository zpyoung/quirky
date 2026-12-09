import { Buffer } from 'node:buffer'
import type { Debugger, WebContents } from 'electron'
import { readBrowserScreencastImageSize } from './browser-screencast-image-size'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import { holdPaintUntilCdpCaptureSettles, holdPaintUntilSettled } from './guest-paint-hold'
import type {
  BrowserScreencastOptions,
  PendingScreencastFrame
} from './browser-screencast-stream-types'
import { positiveInteger, scaleSnapshotToFit } from './browser-screencast-viewport-fit'
import { sharedPromiseSettlementWaiters } from '../../shared/promise-settlement-waiters'
import {
  captureOffscreenPage,
  isOffscreenBrowserGuest,
  OFFSCREEN_CAPTURE_SETTLE_MS
} from './offscreen-page-viewport-capture-gate'

const SNAPSHOT_CAPTURE_TIMEOUT_MS = 10_000

type BrowserScreencastSnapshotCaptureDeps = {
  webContents: WebContents
  dbg: Debugger
  options: BrowserScreencastOptions
  isClosed: () => boolean
  isStopping: () => boolean
  getSeq: () => number
  queueFrame: (frame: PendingScreencastFrame) => void
  applyDeviceMetricsOverride: (cancelled: () => boolean) => Promise<boolean>
  runCapture: (work: () => Promise<void>) => Promise<void>
  resizeSignal: () => AbortSignal
  stopSignal: AbortSignal
}

export type BrowserScreencastSnapshotCapture = {
  emitSnapshotFrame: (initialOnly: boolean, generation?: number) => Promise<void>
  emitStillFrame: () => Promise<void>
  scheduleNavigationFrameCapture: (reason?: 'viewport-recovery') => void
  clearNavigationCaptureTimer: () => void
  bumpGeneration: () => void
}

export function createBrowserScreencastSnapshotCapture(
  deps: BrowserScreencastSnapshotCaptureDeps
): BrowserScreencastSnapshotCapture {
  const { webContents, dbg, options, isClosed, isStopping, getSeq, queueFrame } = deps
  const { applyDeviceMetricsOverride } = deps
  const holdPaint = options.holdPaint ?? (() => () => {})

  let snapshotGeneration = 0
  let navigationCaptureTimer: ReturnType<typeof setTimeout> | null = null
  let navigationCaptureGeneration: number | undefined

  const clearNavigationCaptureTimer = (): void => {
    navigationCaptureGeneration = undefined
    if (navigationCaptureTimer) {
      clearTimeout(navigationCaptureTimer)
      navigationCaptureTimer = null
    }
  }

  const scheduleNavigationFrameCapture = (reason?: 'viewport-recovery'): void => {
    if (isClosed() || isStopping()) {
      return
    }
    if (reason === 'viewport-recovery' && navigationCaptureGeneration === snapshotGeneration) {
      return
    }
    clearNavigationCaptureTimer()
    const generation = ++snapshotGeneration
    navigationCaptureGeneration = generation
    // Why: static pages can finish navigation without producing a live
    // screencast frame, leaving mobile on the previous page image.
    navigationCaptureTimer = setTimeout(() => {
      navigationCaptureTimer = null
      void emitSnapshotFrame(false, generation).finally(() => {
        if (navigationCaptureGeneration === generation) {
          navigationCaptureGeneration = undefined
        }
      })
    }, 250)
  }

  const isSnapshotStale = (initialOnly: boolean, generation?: number): boolean =>
    isClosed() ||
    isStopping() ||
    (initialOnly && getSeq() > 0) ||
    (generation !== undefined && generation !== snapshotGeneration)

  const emitSnapshotFrame = (
    initialOnly: boolean,
    generation = snapshotGeneration
  ): Promise<void> => {
    const resizeSignal = deps.resizeSignal()
    const isStale = (): boolean => resizeSignal.aborted || isSnapshotStale(initialOnly, generation)
    return deps.runCapture(() => captureSnapshotFrame(isStale))
  }

  const captureSnapshotFrame = async (isStale: () => boolean): Promise<void> => {
    if (isStale()) {
      return
    }
    try {
      if (!(await applyDeviceMetricsOverride(isStale)) || isStale()) {
        return
      }
      const viewportWidth = positiveInteger(options.viewportWidth)
      const viewportHeight = positiveInteger(options.viewportHeight)
      let image: Uint8Array | null = null
      const captureSignal = AbortSignal.any([deps.stopSignal, deps.resizeSignal()])
      if (viewportWidth && viewportHeight && typeof webContents.capturePage === 'function') {
        try {
          const deadline = new AbortController()
          const signal = AbortSignal.any([captureSignal, deadline.signal])
          const capture = captureOffscreenPage(
            webContents,
            () => {
              if (isStale()) {
                return Promise.resolve(null)
              }
              return holdPaintUntilSettled(holdPaint, () =>
                webContents.capturePage({
                  x: 0,
                  y: 0,
                  width: viewportWidth,
                  height: viewportHeight
                })
              )
            },
            { native: true, signal }
          )
          const nativeImage = await sharedPromiseSettlementWaiters(capture).wait({
            signal,
            timeoutMs: isOffscreenBrowserGuest(webContents)
              ? OFFSCREEN_CAPTURE_SETTLE_MS
              : SNAPSHOT_CAPTURE_TIMEOUT_MS,
            onAbandon: () => deadline.abort()
          })
          if (nativeImage) {
            const capture = scaleSnapshotToFit(nativeImage, options)
            const buffer =
              options.format === 'png' ? capture.toPNG() : capture.toJPEG(options.quality)
            if (buffer.byteLength > 0) {
              image =
                buffer.buffer.byteLength === buffer.byteLength ? buffer : new Uint8Array(buffer)
            }
          }
        } catch {
          image = null
        }
      }
      if (isStale()) {
        return
      }
      // Why: Page.startScreencast may not produce a frame for an already-painted
      // blank/static page, which leaves remote browser clients showing only the shell.
      if (!image) {
        const screenshotParams = {
          format: options.format,
          ...(options.format === 'jpeg' ? { quality: options.quality } : {}),
          ...(viewportWidth && viewportHeight
            ? {
                // Why: mobile emulation + DPR can make Chromium capture a larger
                // surface than the visual viewport. Clipping keeps fallback frames
                // in the same coordinate space as live screencast frames.
                clip: {
                  x: 0,
                  y: 0,
                  width: viewportWidth,
                  height: viewportHeight,
                  scale: 1
                }
              }
            : {}),
          captureBeyondViewport: false
        }
        const capture = runDebuggerCommandWithTimeout('Page.captureScreenshot', () =>
          captureOffscreenPage(
            webContents,
            () => {
              if (isStale()) {
                return Promise.resolve(null)
              }
              return holdPaintUntilCdpCaptureSettles(webContents, holdPaint, () =>
                dbg.sendCommand('Page.captureScreenshot', screenshotParams)
              )
            },
            { signal: captureSignal }
          )
        )
        const result = await sharedPromiseSettlementWaiters(capture).wait({ signal: captureSignal })
        if (isStale()) {
          return
        }
        const payload =
          result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
        const data = typeof payload.data === 'string' ? payload.data : null
        if (!data) {
          return
        }
        const decoded = Buffer.from(data, 'base64')
        image = decoded.buffer.byteLength === decoded.byteLength ? decoded : new Uint8Array(decoded)
      }
      if (isStale()) {
        return
      }
      const imageSize = readBrowserScreencastImageSize(image, options.format)
      const baseMetadata =
        viewportWidth && viewportHeight
          ? { deviceWidth: viewportWidth, deviceHeight: viewportHeight }
          : imageSize
            ? { deviceWidth: imageSize.width, deviceHeight: imageSize.height }
            : {}
      queueFrame({
        // Why: static pages may only produce this fallback capture. Without
        // dimensions, mobile clients stretch it to the phone aspect ratio.
        metadata: {
          ...baseMetadata,
          ...(imageSize ? { imageWidth: imageSize.width, imageHeight: imageSize.height } : {})
        },
        image
      })
    } catch {
      // Best effort only: live Page.screencastFrame events still drive the stream.
    }
  }

  return {
    emitSnapshotFrame,
    emitStillFrame: () => emitSnapshotFrame(false, ++snapshotGeneration),
    scheduleNavigationFrameCapture,
    clearNavigationCaptureTimer,
    bumpGeneration: () => {
      snapshotGeneration += 1
    }
  }
}
