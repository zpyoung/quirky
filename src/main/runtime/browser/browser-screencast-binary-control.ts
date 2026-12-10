import {
  BrowserScreencastOpcode,
  decodeBrowserScreencastControlMessage
} from '../../../shared/browser-screencast-protocol'
import type { BrowserScreencastViewport } from '../../browser/browser-screencast-stream-types'
import type { RpcContext } from '../rpc/core'
import {
  clampInteger,
  hasScreencastViewportSize,
  normalizeScreencastViewport
} from './browser-screencast-budget'
import type {
  ActiveBrowserScreencastPage,
  ActiveBrowserScreencastSubscriber
} from './browser-screencast-contracts'
import { applyScreencastLaneFrameBudget } from './browser-screencast-page-lanes'

export function attachScreencastBinaryControl(
  active: ActiveBrowserScreencastPage,
  subscriptionId: string,
  subscriber: ActiveBrowserScreencastSubscriber,
  register: RpcContext['registerBinaryMessageHandler'],
  updateViewport: (viewport: BrowserScreencastViewport) => Promise<boolean>
): (() => void) | undefined {
  if (!register || !subscriber.emit) {
    return undefined
  }
  let queued: Extract<
    NonNullable<ReturnType<typeof decodeBrowserScreencastControlMessage>>,
    { opcode: BrowserScreencastOpcode.UpdateViewport }
  > | null = null
  let running = false
  let stopped = false
  const isCurrent = (): boolean =>
    !stopped && !active.stopping && active.subscribers.get(subscriptionId) === subscriber
  const drain = async (): Promise<void> => {
    running = true
    try {
      while (queued && isCurrent()) {
        const message = queued
        queued = null
        const viewport = normalizeScreencastViewport(message)
        const { requestId } = message
        const budget = subscriber.budget
        const maxWidth = clampInteger(message.maxWidth, 320, 3840, budget.maxWidth)
        const maxHeight = clampInteger(message.maxHeight, 240, 2160, budget.maxHeight)
        if (maxWidth !== budget.maxWidth || maxHeight !== budget.maxHeight) {
          subscriber.budget = { ...budget, maxWidth, maxHeight }
          void applyScreencastLaneFrameBudget(active, subscriber.lane).catch(() => {})
        }
        if (!hasScreencastViewportSize(viewport)) {
          if (requestId !== undefined && isCurrent()) {
            subscriber.emit?.({
              type: 'viewportUpdateFailed',
              requestId,
              message: 'A browser viewport requires both dimensions.'
            })
          }
          continue
        }
        try {
          const applied = await updateViewport(viewport)
          if (applied && !queued && isCurrent()) {
            subscriber.emit?.({ type: 'viewportUpdated', ...viewport, requestId })
          }
        } catch (error) {
          if (!queued && isCurrent()) {
            subscriber.emit?.({
              type: 'viewportUpdateFailed',
              requestId,
              message: error instanceof Error ? error.message : 'Failed to update browser viewport.'
            })
          }
        }
      }
    } finally {
      running = false
    }
  }
  let remove: () => void
  try {
    remove = register((bytes) => {
      if (!isCurrent()) {
        return
      }
      const message = decodeBrowserScreencastControlMessage(bytes)
      if (!message) {
        return
      }
      if (message.opcode === BrowserScreencastOpcode.Ack) {
        subscriber.frameCredit?.acknowledge(message.seq)
      } else {
        queued = message
        if (!running) {
          void drain().catch(() => {})
        }
      }
    })
  } catch {
    return undefined
  }
  return () => {
    stopped = true
    queued = null
    remove()
  }
}
