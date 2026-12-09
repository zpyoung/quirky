import type { WebContents } from 'electron'
import type { BrowserScreencastFrameMetadata } from '../../shared/browser-screencast-protocol'
import type { BrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import {
  clampScreencastViewportToGuestView,
  isEmbedderSizedScreencastGuest,
  readScreencastGuestViewSize,
  type BrowserScreencastGuestViewSize
} from './browser-screencast-guest-view-limit'
import type { BrowserScreencastViewport } from './browser-screencast-stream-types'

export function sameScreencastViewport(
  a: BrowserScreencastViewport,
  b: BrowserScreencastViewport
): boolean {
  return (
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight &&
    a.deviceScaleFactor === b.deviceScaleFactor &&
    a.mobile === b.mobile
  )
}

export function createBrowserScreencastEmulatedViewport(deps: {
  webContents: WebContents
  initialViewport: BrowserScreencastViewport
  deviceMetrics: BrowserScreencastDeviceMetrics
  onViewport: (viewport: BrowserScreencastViewport) => void
  reemulate: () => Promise<void>
}) {
  const { initialViewport, deviceMetrics } = deps
  const embedderSized = isEmbedderSizedScreencastGuest(deps.webContents)
  let requested = initialViewport
  let confirmedRequest = initialViewport
  let target = initialViewport
  let applied: BrowserScreencastViewport = {}
  let revision = 0
  let settledRevision = 0
  let guestViewSize: BrowserScreencastGuestViewSize | null = null

  const fitRequest = (): boolean => {
    const next = clampScreencastViewportToGuestView(requested, guestViewSize)
    if (sameScreencastViewport(target, next)) {
      return false
    }
    target = next
    revision += 1
    return true
  }
  const apply = async (isCancelled: () => boolean, maxAttempts = 1): Promise<boolean> => {
    const version = revision
    const next = target
    const request = requested
    try {
      for (
        let attempt = 0;
        attempt < maxAttempts && !isCancelled() && version === revision;
        attempt += 1
      ) {
        if (await deviceMetrics.apply(next)) {
          confirmedRequest = request
          if (!sameScreencastViewport(applied, next)) {
            applied = next
            deps.onViewport(next)
          }
          settledRevision = version
          return version === revision && !isCancelled()
        }
      }
      if (maxAttempts > 1 && version === revision && !isCancelled()) {
        throw new Error(
          'Browser viewport metrics could not be confirmed after a concurrent change.'
        )
      }
      return false
    } catch (error) {
      if (version === revision) {
        requested = confirmedRequest
        target = applied
        settledRevision = version
      }
      throw error
    }
  }
  return {
    request(viewport: BrowserScreencastViewport): void {
      requested = viewport
      fitRequest()
    },
    apply,
    getAppliedViewport: (): BrowserScreencastViewport => applied,
    isApplied: (viewport: BrowserScreencastViewport): boolean =>
      revision === settledRevision &&
      sameScreencastViewport(
        clampScreencastViewportToGuestView(viewport, guestViewSize),
        applied
      ) &&
      deviceMetrics.isApplied(applied),
    observeGuestViewSize(metadata: BrowserScreencastFrameMetadata): boolean {
      if (embedderSized) {
        const size = readScreencastGuestViewSize(metadata)
        if (size && (size.width !== guestViewSize?.width || size.height !== guestViewSize.height)) {
          guestViewSize = size
          if (fitRequest()) {
            void deps.reemulate().catch(() => {})
          }
        }
      }
      return revision !== settledRevision
    }
  }
}

export function createScreencastViewportScheduler(deps: {
  enqueue: (work: () => Promise<void>) => Promise<void>
  stopping: () => boolean
  apply: (isCancelled: () => boolean, maxAttempts: number) => Promise<boolean>
  refreshFrames: () => void
}) {
  let resize = new AbortController()
  let next: Promise<void> | null = null
  let revision = 0
  return {
    signal: (): AbortSignal => resize.signal,
    reemulate(): Promise<void> {
      revision += 1
      resize.abort()
      if (next) {
        return next
      }
      // One writer and one queued target; resolve as soon as metrics land, never after a screenshot.
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      next = promise
      void deps
        .enqueue(async () => {
          next = null
          const writing = revision
          const cancelled = (): boolean => deps.stopping() || writing !== revision
          try {
            const applied = await deps.apply(cancelled, 3)
            if (!applied && next) {
              awaitNext(next, resolve, reject)
              return
            }
            if (!cancelled()) {
              resize = new AbortController()
              deps.refreshFrames()
            }
            resolve()
          } catch (error) {
            if (next) {
              awaitNext(next, resolve, reject)
              return
            }
            if (!cancelled()) {
              resize = new AbortController()
              deps.refreshFrames()
            }
            reject(error)
          }
        })
        .catch(reject)
      return promise
    }
  }
}

function awaitNext(
  next: Promise<void>,
  resolve: () => void,
  reject: (reason: unknown) => void
): void {
  void next.then(resolve, reject)
}
