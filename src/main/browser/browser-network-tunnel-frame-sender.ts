import {
  BrowserNetworkTunnelOpcode,
  encodeBrowserNetworkTunnelFrame,
  encodeBrowserNetworkTunnelWindowUpdate,
  type BrowserNetworkTunnelFrame
} from '../../shared/browser-network-tunnel-protocol'
import type { BrowserNetworkTunnelSessionOptions } from './browser-network-tunnel-stream-state'

export function sendBrowserNetworkTunnelFrame(
  sendBinary: BrowserNetworkTunnelSessionOptions['sendBinary'],
  frame: BrowserNetworkTunnelFrame
): boolean {
  try {
    return sendBinary(encodeBrowserNetworkTunnelFrame(frame))
  } catch {
    return false
  }
}

const IMMEDIATE_WINDOW_UPDATE_BYTES = 128 * 1024

export class BrowserNetworkTunnelFrameSender {
  private pendingWindowUpdates = new Map<number, number>()
  private flushingWindowUpdates = new Map<number, number>()
  private flushScheduled = false

  constructor(
    private readonly tunnelGeneration: number,
    private readonly sendBinary: BrowserNetworkTunnelSessionOptions['sendBinary'],
    private readonly onRejected?: () => void,
    private readonly canSend?: () => boolean
  ) {}

  send(
    opcode: BrowserNetworkTunnelOpcode,
    streamId: number,
    payload: Uint8Array<ArrayBufferLike> = new Uint8Array()
  ): boolean {
    if (
      opcode === BrowserNetworkTunnelOpcode.Close ||
      opcode === BrowserNetworkTunnelOpcode.Error
    ) {
      this.discardWindowUpdate(streamId)
    }
    if (this.canSend && !this.canSend()) {
      return false
    }
    const accepted = sendBrowserNetworkTunnelFrame(this.sendBinary, {
      opcode,
      tunnelGeneration: this.tunnelGeneration,
      streamId,
      payload
    })
    if (!accepted) {
      this.pendingWindowUpdates.clear()
      this.flushingWindowUpdates.clear()
      this.onRejected?.()
    }
    return accepted
  }

  sendWindowUpdate(streamId: number, credit: number): boolean {
    if (credit === 0) {
      return true
    }
    if (this.canSend && !this.canSend()) {
      return false
    }
    const accumulated = (this.pendingWindowUpdates.get(streamId) ?? 0) + credit
    if (accumulated >= IMMEDIATE_WINDOW_UPDATE_BYTES) {
      this.pendingWindowUpdates.delete(streamId)
      return this.send(
        BrowserNetworkTunnelOpcode.WindowUpdate,
        streamId,
        encodeBrowserNetworkTunnelWindowUpdate(accumulated)
      )
    }
    this.pendingWindowUpdates.set(streamId, accumulated)
    if (!this.flushScheduled) {
      this.flushScheduled = true
      queueMicrotask(() => this.flushWindowUpdates())
    }
    return true
  }

  discardWindowUpdate(streamId: number): void {
    this.pendingWindowUpdates.delete(streamId)
    this.flushingWindowUpdates.delete(streamId)
  }

  private flushWindowUpdates(): void {
    this.flushScheduled = false
    if (this.pendingWindowUpdates.size === 0) {
      return
    }
    const batch = this.pendingWindowUpdates
    this.pendingWindowUpdates = this.flushingWindowUpdates
    this.flushingWindowUpdates = batch
    try {
      for (const [streamId, credit] of batch) {
        if (
          !this.send(
            BrowserNetworkTunnelOpcode.WindowUpdate,
            streamId,
            encodeBrowserNetworkTunnelWindowUpdate(credit)
          )
        ) {
          break
        }
      }
    } finally {
      batch.clear()
    }
  }

  sendError(streamId: number, code: string): boolean {
    return this.send(BrowserNetworkTunnelOpcode.Error, streamId, new TextEncoder().encode(code))
  }
}
