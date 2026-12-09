import { Buffer } from 'node:buffer'
import type { WebContents } from 'electron'
import {
  BrowserScreencastOpcode,
  encodeBrowserScreencastFrame,
  type BrowserScreencastFrameMetadata
} from '../../shared/browser-screencast-protocol'
import { sendDebuggerCommand } from './browser-screencast-debugger-command'
import type {
  BrowserScreencastOptions,
  PendingScreencastFrame
} from './browser-screencast-stream-types'

const BACKPRESSURE_RETRY_MS = 50

type BrowserScreencastFramePacerDeps = {
  dbg: WebContents['debugger']
  options: BrowserScreencastOptions
  isClosed: () => boolean
  isStopping: () => boolean
  readZoomFactor: () => number
}

export type BrowserScreencastFramePacer = {
  queueFrame: (frame: PendingScreencastFrame) => void
  isDuplicateRawLiveFrame: (data: string, metadata: BrowserScreencastFrameMetadata) => boolean
  paceDuplicateAck: (sessionId: number) => void
  invalidateDuplicateCache: () => void
  ackFrame: (sessionId: number | undefined) => void
  clearPending: (ackPending?: boolean) => void
  getSeq: () => number
}

function sameFrameGeometry(
  a: BrowserScreencastFrameMetadata,
  b: BrowserScreencastFrameMetadata
): boolean {
  return (
    a.offsetTop === b.offsetTop &&
    a.pageScaleFactor === b.pageScaleFactor &&
    a.zoomFactor === b.zoomFactor &&
    a.deviceWidth === b.deviceWidth &&
    a.deviceHeight === b.deviceHeight &&
    a.imageWidth === b.imageWidth &&
    a.imageHeight === b.imageHeight &&
    a.scrollOffsetX === b.scrollOffsetX &&
    a.scrollOffsetY === b.scrollOffsetY
  )
}

export function createBrowserScreencastFramePacer(
  deps: BrowserScreencastFramePacerDeps
): BrowserScreencastFramePacer {
  const { dbg, options, isClosed, isStopping } = deps
  const readZoom = (metadata: BrowserScreencastFrameMetadata): void => {
    const zoom = deps.readZoomFactor()
    if (Number.isFinite(zoom) && zoom > 0 && zoom !== 1) {
      metadata.zoomFactor = zoom
    }
  }
  let seq = 0
  let lastFrameSentAt = -Infinity
  let lastDuplicateAckAt = -Infinity
  let lastEmittedImage: Uint8Array | undefined
  let lastEmittedMetadata: BrowserScreencastFrameMetadata | undefined
  let lastRawBase64: string | undefined
  let lastRawMetadata: BrowserScreencastFrameMetadata | undefined
  let pendingFrame: PendingScreencastFrame | null = null
  let pendingFrameTimer: ReturnType<typeof setTimeout> | null = null
  const pendingDuplicateAcks: number[] = []
  let duplicateAckTimer: ReturnType<typeof setTimeout> | null = null

  const ackScreencastFrame = (sessionId: number | undefined): void => {
    if (sessionId === undefined) {
      return
    }
    // Why: CDP only sends the next frame after ACK; delaying ACK for
    // throttled frames applies back-pressure before Chromium/base64 work piles up.
    void sendDebuggerCommand(dbg, 'Page.screencastFrameAck', { sessionId }).catch(() => {})
  }

  const clearDuplicateAcks = (ackPending: boolean): void => {
    if (duplicateAckTimer) {
      clearTimeout(duplicateAckTimer)
      duplicateAckTimer = null
    }
    if (ackPending && pendingDuplicateAcks.length > 0) {
      lastDuplicateAckAt = Date.now()
      for (const sessionId of pendingDuplicateAcks) {
        ackScreencastFrame(sessionId)
      }
    }
    pendingDuplicateAcks.length = 0
  }

  const paceDuplicateAck = (sessionId: number): void => {
    const now = Date.now()
    const elapsed = now - Math.max(lastFrameSentAt, lastDuplicateAckAt)
    const delay = options.minFrameIntervalMs - elapsed
    if (options.minFrameIntervalMs <= 0 || delay <= 0) {
      clearDuplicateAcks(true)
      lastDuplicateAckAt = now
      ackScreencastFrame(sessionId)
      return
    }
    // A repeated session ID still consumes a credit for each CDP event.
    pendingDuplicateAcks.push(sessionId)
    duplicateAckTimer ??= setTimeout(() => {
      duplicateAckTimer = null
      clearDuplicateAcks(!isClosed() && !isStopping())
    }, delay)
  }

  const invalidateDuplicateCache = (): void => {
    lastEmittedImage = undefined
    lastEmittedMetadata = undefined
    lastRawBase64 = undefined
    lastRawMetadata = undefined
  }

  const clearPendingFrameTimer = (ackPending = false): void => {
    const pending = pendingFrame
    pendingFrame = null
    if (pendingFrameTimer) {
      clearTimeout(pendingFrameTimer)
      pendingFrameTimer = null
    }
    if (ackPending) {
      ackScreencastFrame(pending?.sessionId)
    }
  }

  const emitFrame = (frame: PendingScreencastFrame): void => {
    lastFrameSentAt = Date.now()
    const accepted = options.onFrame(
      encodeBrowserScreencastFrame({
        opcode: BrowserScreencastOpcode.Frame,
        seq: seq++,
        format: options.format,
        // Why: Chromium sometimes omits device dimensions on static/mobile
        // pages; carrying viewport/image dimensions prevents client stretch.
        metadata: frame.metadata,
        image: frame.image
      })
    )
    if (accepted === false) {
      pendingFrame = frame
      schedulePendingFrame(BACKPRESSURE_RETRY_MS)
      return
    }
    lastEmittedImage = frame.image
    lastEmittedMetadata = frame.metadata
    lastRawBase64 = frame.rawBase64
    lastRawMetadata = frame.rawMetadata
    ackScreencastFrame(frame.sessionId)
  }

  const schedulePendingFrame = (delay: number): void => {
    if (pendingFrameTimer || isClosed() || isStopping()) {
      return
    }
    pendingFrameTimer = setTimeout(() => {
      pendingFrameTimer = null
      const latest = pendingFrame
      pendingFrame = null
      if (isClosed() || isStopping() || !latest) {
        return
      }
      emitFrame(latest)
    }, delay)
  }

  const queueFrame = (frame: PendingScreencastFrame): void => {
    if (isClosed() || isStopping()) {
      return
    }
    if (frame.rawMetadata === undefined) {
      readZoom(frame.metadata)
    }
    if (
      frame.sessionId !== undefined &&
      lastEmittedImage !== undefined &&
      lastEmittedImage.byteLength === frame.image.byteLength &&
      lastEmittedMetadata &&
      sameFrameGeometry(lastEmittedMetadata, frame.metadata) &&
      Buffer.compare(lastEmittedImage, frame.image) === 0
    ) {
      // The latest live frame may return to the displayed image before a queued change gets sent.
      clearPendingFrameTimer(true)
      lastRawBase64 = frame.rawBase64
      lastRawMetadata = frame.rawMetadata
      paceDuplicateAck(frame.sessionId)
      return
    }

    const delay = options.minFrameIntervalMs - (Date.now() - lastFrameSentAt)
    if (options.minFrameIntervalMs <= 0 || delay <= 0) {
      clearPendingFrameTimer(true)
      emitFrame(frame)
      return
    }

    // Retain the newest throttled frame: a still page may never emit another.
    ackScreencastFrame(pendingFrame?.sessionId)
    pendingFrame = frame
    schedulePendingFrame(delay)
  }

  return {
    queueFrame,
    isDuplicateRawLiveFrame: (data, metadata) => {
      readZoom(metadata)
      return (
        pendingFrame === null &&
        lastRawMetadata !== undefined &&
        lastRawBase64?.length === data.length &&
        sameFrameGeometry(lastRawMetadata, metadata) &&
        lastRawBase64 === data
      )
    },
    paceDuplicateAck,
    invalidateDuplicateCache,
    ackFrame: ackScreencastFrame,
    clearPending: (ackPending = false) => {
      clearPendingFrameTimer(ackPending)
      clearDuplicateAcks(ackPending)
      invalidateDuplicateCache()
    },
    getSeq: () => seq
  }
}
