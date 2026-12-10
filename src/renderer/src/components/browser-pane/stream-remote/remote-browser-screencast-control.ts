import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  encodeBrowserScreencastAck,
  encodeBrowserScreencastUpdateViewport,
  readBrowserScreencastFrameSeq,
  type BrowserScreencastViewportUpdate
} from '../../../../../shared/browser-screencast-protocol'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { BrowserScreencastReadyResult } from '../../../../../shared/runtime-browser-contracts'

export type ScreencastBinarySender = {
  sendBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
  trySendBinary?: (bytes: Uint8Array<ArrayBufferLike>) => Promise<boolean>
}

export function createRemoteBrowserScreencastControl(
  target: RuntimeClientTarget,
  isCurrent: () => boolean
) {
  const lifetime = new AbortController()
  let ready: BrowserScreencastReadyResult | undefined
  let sender: ScreencastBinarySender | undefined
  let pendingAck: number | undefined
  let framesSinceAck = 0
  let firstAck = true
  let rpcPending = false
  let ackTimer: ReturnType<typeof setTimeout> | undefined
  const clearAckTimer = (): void => {
    clearTimeout(ackTimer)
    ackTimer = undefined
  }
  const flushAck = (): void => {
    clearAckTimer()
    if (
      !ready?.frameAck ||
      pendingAck === undefined ||
      !isCurrent() ||
      lifetime.signal.aborted ||
      rpcPending
    ) {
      return
    }
    const seq = pendingAck
    pendingAck = undefined
    framesSinceAck = 0
    firstAck = false
    if (ready.binaryControl && sender?.sendBinary) {
      sender.sendBinary(encodeBrowserScreencastAck(seq))
      return
    }
    rpcPending = true
    void callRuntimeRpc(
      target,
      'browser.screencast.ack',
      { subscriptionId: ready.subscriptionId, seq },
      {
        skipCompatibilityCheck: true,
        suppressFeatureInteraction: true,
        timeoutMs: 5000,
        signal: lifetime.signal
      }
    )
      .catch(() => {})
      .finally(() => {
        rpcPending = false
        flushAck()
      })
  }
  return {
    attach(senderHandle: ScreencastBinarySender): void {
      sender = senderHandle
      flushAck()
    },
    onReady(event: BrowserScreencastReadyResult): void {
      ready = event
    },
    noteFrame(bytes: Uint8Array<ArrayBufferLike>): void {
      if (!ready?.frameAck || lifetime.signal.aborted || !isCurrent()) {
        return
      }
      const seq = readBrowserScreencastFrameSeq(bytes)
      if (seq === null) {
        return
      }
      pendingAck = seq
      framesSinceAck += 1
      if (firstAck || framesSinceAck >= 2) {
        flushAck()
      } else {
        ackTimer ??= setTimeout(flushAck, 32)
      }
    },
    updateViewport(viewport: BrowserScreencastViewportUpdate): Promise<boolean> | null {
      if (!ready?.binaryControl || !isCurrent() || lifetime.signal.aborted || !sender) {
        return null
      }
      const bytes = encodeBrowserScreencastUpdateViewport(viewport)
      if (sender.trySendBinary) {
        return sender.trySendBinary(bytes).catch(() => false)
      }
      if (sender.sendBinary) {
        sender.sendBinary(bytes)
        return Promise.resolve(true)
      }
      return null
    },
    dispose(): void {
      lifetime.abort()
      clearAckTimer()
    }
  }
}
