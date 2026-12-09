import type { ActiveBrowserScreencastSubscriber } from './browser/browser-screencast-contracts'
import { readBrowserScreencastFrameSeq } from '../../shared/browser-screencast-protocol'
import { isRemoteRuntimeBinaryFrameWithinLimit } from '../../shared/remote-runtime-memory-limits'
import { recordScreencastSubscriberSend } from './browser-screencast-ghost-subscriber-eviction'
import {
  sendRemoteBrowserScreencastFrame,
  type ScreencastFrameSendOutcome
} from './remote-browser-screencast-frame-admission'

export const SCREENCAST_PENDING_FRAME_RETRY_MS = 16

/**
 * Sends one frame to one viewer. A frame its socket did not take is kept as the viewer's newest
 * pending frame and retried until taken: an idle page produces no next frame, so without the retry
 * a viewer behind a briefly full socket keeps a stale picture until the page changes.
 */
export function deliverScreencastSubscriberFrame(
  subscriber: ActiveBrowserScreencastSubscriber,
  bytes: Uint8Array<ArrayBufferLike>
): void {
  const outcome = sendSubscriberFrame(subscriber, bytes)
  subscriber.pendingFrame = outcome === 'handled' ? null : bytes
  // Why: a backlogged socket is alive and busy, so only a refusal is evidence of a ghost viewer.
  if (outcome === 'refused' || outcome === 'handled') {
    subscriber.delivery = recordScreencastSubscriberSend(subscriber.delivery, outcome === 'handled')
  }
  if (outcome === 'refused' || outcome === 'backlogged') {
    schedulePendingFrameRetry(subscriber)
  } else if (subscriber.pendingFrameRetry) {
    clearTimeout(subscriber.pendingFrameRetry)
    subscriber.pendingFrameRetry = null
  }
}

/** Paths that remove a viewer that may have received frames call this, so no retry outlives it. */
export function cancelScreencastSubscriberFrameRetry(
  subscriber: ActiveBrowserScreencastSubscriber
): void {
  if (subscriber.pendingFrameRetry) {
    clearTimeout(subscriber.pendingFrameRetry)
    subscriber.pendingFrameRetry = null
  }
  subscriber.pendingFrame = null
  subscriber.stopFrameCredit?.()
  subscriber.stopFrameCredit = undefined
  subscriber.frameCredit = undefined
}

function sendSubscriberFrame(
  subscriber: ActiveBrowserScreencastSubscriber,
  bytes: Uint8Array<ArrayBufferLike>
): ScreencastFrameSendOutcome | 'awaiting-credit' {
  const credit = subscriber.frameCredit
  if (!credit) {
    return sendRemoteBrowserScreencastFrame(subscriber.sendBinary, bytes)
  }
  if (!isRemoteRuntimeBinaryFrameWithinLimit(bytes)) {
    return 'handled'
  }
  const seq = readBrowserScreencastFrameSeq(bytes)
  if (seq === null) {
    return 'handled'
  }
  if (!credit.canSend()) {
    return 'awaiting-credit'
  }
  const sent = subscriber.sendBinary(bytes, { dropWhenBacklogged: true })
  if (sent === 'backlogged' || sent === false) {
    return sent === false ? 'refused' : 'backlogged'
  }
  credit.recordSent(seq)
  return 'handled'
}

export function flushScreencastSubscriberFrame(
  subscriber: ActiveBrowserScreencastSubscriber
): void {
  if (subscriber.pendingFrameRetry) {
    clearTimeout(subscriber.pendingFrameRetry)
    subscriber.pendingFrameRetry = null
  }
  const bytes = subscriber.pendingFrame
  if (!bytes) {
    return
  }
  // Refused retries do not count toward ghost eviction: only produced frames do.
  const outcome = sendSubscriberFrame(subscriber, bytes)
  if (outcome === 'handled') {
    subscriber.pendingFrame = null
    subscriber.delivery = recordScreencastSubscriberSend(subscriber.delivery, true)
  } else if (outcome !== 'awaiting-credit') {
    schedulePendingFrameRetry(subscriber)
  }
}

function schedulePendingFrameRetry(subscriber: ActiveBrowserScreencastSubscriber): void {
  subscriber.pendingFrameRetry ??= setTimeout(
    () => flushScreencastSubscriberFrame(subscriber),
    SCREENCAST_PENDING_FRAME_RETRY_MS
  )
}
