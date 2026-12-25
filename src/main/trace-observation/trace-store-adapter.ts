import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceHolding } from '../../shared/trace-observation'

export type TraceDelivery = {
  version: 1
  /** Random, and closed for good when its history is erased. */
  collection: string
  policyVersion: number
  /** Drop these events by this time even when no purge arrives. */
  retainUntil: string
  /** Sanitized. A retry can repeat an event or carry a newer revision, so key them by event ID. */
  events: TrajectoryEvent[]
}

export type TracePurgeNotice = {
  version: 1
  /** The same on every retry. */
  purge: string
  collections: string[]
  requestedAt: string
}

/**
 * A store outside the host's own, such as an exporter, an index, findings or a cache. It gets
 * nothing until a grant names its `id`.
 */
export type TraceStoreAdapter = {
  id: string
  holds: readonly TraceHolding[]
  deliver(delivery: TraceDelivery, signal: AbortSignal): Promise<void>
  /**
   * Resolve only when every copy is gone, including queued retries and anything already sent on. From
   * then on refuse deliveries for these collections: one that timed out here can still arrive late.
   */
  purge(notice: TracePurgeNotice, signal: AbortSignal): Promise<void>
}

/** Thrown by an adapter that can't reach its storage. No other detail of an error is kept. */
export class TraceStoreOfflineError extends Error {
  constructor() {
    super('trace_store_offline')
    this.name = 'TraceStoreOfflineError'
  }
}
