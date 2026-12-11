import { Buffer } from 'node:buffer'
import type { BrowserScreencastFrameMetadata } from '../../shared/browser-screencast-protocol'
import { enrichFrameMetadata, readFrameMetadata } from './browser-screencast-frame-metadata'
import { readBrowserScreencastImageSize } from './browser-screencast-image-size'
import type {
  BrowserScreencastOptions,
  PendingScreencastFrame
} from './browser-screencast-stream-types'
import { isLiveFrameCompatibleWithViewport } from './browser-screencast-viewport-fit'
import type { BrowserJavaScriptDialog } from '../../shared/browser-javascript-dialog'

type BrowserScreencastFrameHandlerDeps = {
  options: BrowserScreencastOptions
  isClosed: () => boolean
  isStopping: () => boolean
  queueFrame: (frame: PendingScreencastFrame) => void
  isDuplicateRawLiveFrame: (data: string, metadata: BrowserScreencastFrameMetadata) => boolean
  paceDuplicateAck: (sessionId: number) => void
  ackScreencastFrame: (sessionId: number | undefined) => void
  scheduleNavigationFrameCapture: (reason: 'viewport-recovery') => void
  clearNavigationCaptureTimer: () => void
  bumpSnapshotGeneration: () => void
  /** True when the frame showed the guest at a size the stream must re-emulate for, so it is stale. */
  observeGuestViewSize: (metadata: BrowserScreencastFrameMetadata) => boolean
}

export function createBrowserScreencastFrameHandler(
  deps: BrowserScreencastFrameHandlerDeps
): (params: unknown) => void {
  const { options, isClosed, isStopping, queueFrame, ackScreencastFrame } = deps
  const { isDuplicateRawLiveFrame, paceDuplicateAck } = deps
  const { scheduleNavigationFrameCapture, clearNavigationCaptureTimer, bumpSnapshotGeneration } =
    deps
  const { observeGuestViewSize } = deps

  return (params: unknown): void => {
    if (isClosed()) {
      return
    }
    const payload = params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
    const data = typeof payload.data === 'string' ? payload.data : null
    const sessionId =
      typeof payload.sessionId === 'number' && Number.isFinite(payload.sessionId)
        ? payload.sessionId
        : null
    if (sessionId === null) {
      return
    }
    if (!data || isStopping()) {
      ackScreencastFrame(sessionId)
      return
    }

    try {
      const metadata = readFrameMetadata(payload.metadata)
      if (observeGuestViewSize(metadata)) {
        ackScreencastFrame(sessionId)
        return
      }
      if (isDuplicateRawLiveFrame(data, metadata)) {
        bumpSnapshotGeneration()
        clearNavigationCaptureTimer()
        paceDuplicateAck(sessionId)
        return
      }
      const decoded = Buffer.from(data, 'base64')
      const image =
        decoded.buffer.byteLength === decoded.byteLength ? decoded : new Uint8Array(decoded)
      // Why: image dimension parsing happens for every live frame; share the
      // result between stale-frame rejection and metadata enrichment.
      const imageSize = readBrowserScreencastImageSize(image, options.format)
      if (!isLiveFrameCompatibleWithViewport(imageSize, options)) {
        // Why: after tab switches/navigation Chromium can briefly stream the
        // host surface instead of the requested client viewport. Dropping that
        // frame keeps the client from rendering server-sized blank gutters.
        ackScreencastFrame(sessionId)
        scheduleNavigationFrameCapture('viewport-recovery')
        return
      }
      bumpSnapshotGeneration()
      clearNavigationCaptureTimer()
      queueFrame({
        metadata: enrichFrameMetadata(metadata, imageSize, options),
        image,
        sessionId,
        rawBase64: data,
        rawMetadata: metadata
      })
    } catch {
      ackScreencastFrame(sessionId)
    }
  }
}

export function createBrowserScreencastPageEventHandler(deps: {
  options: Pick<BrowserScreencastOptions, 'onEvent'>
  isClosed: () => boolean
  scopedDialogs: boolean
  isStopping: () => boolean
  scheduleNavigationFrameCapture: () => void
  openDialog: () => BrowserJavaScriptDialog | null
}): (method: string, params: unknown) => void {
  const { options, isClosed, isStopping, scheduleNavigationFrameCapture, openDialog } = deps
  return (method, params) => {
    if (isClosed() || isStopping()) {
      return
    }
    if (
      deps.scopedDialogs &&
      (method === 'Page.javascriptDialogOpening' || method === 'Page.javascriptDialogClosed')
    ) {
      return
    }
    if (method === 'Page.javascriptDialogOpening') {
      const payload =
        params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
      options.onEvent?.({
        type: 'dialog',
        dialogType: typeof payload.type === 'string' ? payload.type : 'alert',
        message: typeof payload.message === 'string' ? payload.message : 'Browser dialog',
        ...(payload.type === 'prompt' && typeof payload.defaultPrompt === 'string'
          ? { defaultPromptText: payload.defaultPrompt }
          : {})
      })
      return
    }
    if (method === 'Page.javascriptDialogClosed') {
      const open = openDialog()
      options.onEvent?.(
        open
          ? {
              type: 'dialog',
              dialogType: open.type,
              message: open.message,
              ...(open.type === 'prompt' ? { defaultPromptText: open.defaultPromptText } : {})
            }
          : { type: 'dialogClosed' }
      )
      return
    }
    if (method === 'Page.frameNavigated') {
      const payload =
        params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
      const frame = payload.frame && typeof payload.frame === 'object' ? payload.frame : null
      if (!frame || !('parentId' in frame)) {
        scheduleNavigationFrameCapture()
      }
      return
    }
    if (method === 'Page.loadEventFired') {
      scheduleNavigationFrameCapture()
    }
  }
}
