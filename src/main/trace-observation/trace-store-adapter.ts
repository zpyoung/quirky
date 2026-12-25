import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceExportFailure, TraceHolding } from '../../shared/trace-observation'

export type HeldTraceEvent = { position: number; receivedAt: number; event: TrajectoryEvent }

export type TraceDelivery = {
  version: 1
  /** Names this Observe, for a store that several share. */
  observer: string
  /** Random, and closed for good when its history is erased. */
  collection: string
  policyVersion: number
  /** Drop these events by this time even when no purge arrives. */
  retainUntil: string
  /** Sanitized. A retry can repeat an event or carry a newer revision, so key them by event ID. */
  events: TrajectoryEvent[]
  /**
   * What this host holds of the same work, `events` too: every event of each span, the request it
   * belongs to, the call it repeats, the first of its attempt, and how that began and last ended. A
   * later or revised event has a higher position.
   */
  held: HeldTraceEvent[]
}

/** What a store may still have. Everything else it has from this observer is to go. */
export type TraceRetention = {
  observer: string
  collections: { collection: string; receivedSince: number }[]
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
  /** Its files keep the bytes of rows it deleted. */
  keepsDeletedBytes?: true
  /** Resolves once the store has the events. `refused` counts spans it will never take. */
  deliver(delivery: TraceDelivery, signal: AbortSignal): Promise<void | { refused: number }>
  /** Drops what is past its time, and what a delivery cut off by a purge still wrote. */
  expire?(retention: TraceRetention, signal: AbortSignal): Promise<void>
  /** Calls back when the store can be reached again. */
  onReady?(listener: () => void): void
  /**
   * Resolve only when every copy is gone, including queued retries and anything already sent on. From
   * then on refuse deliveries for these collections: one that timed out here can still arrive late.
   */
  purge(notice: TracePurgeNotice, signal: AbortSignal): Promise<void>
}

/** Thrown by an adapter. No other detail of an error is kept. */
export class TraceStoreError extends Error {
  constructor(
    readonly failure: TraceExportFailure,
    /** How long the store asked to be left alone. */
    readonly retryAfterMs: number | null = null
  ) {
    super(`trace_store_${failure}`)
    this.name = 'TraceStoreError'
  }
}

/** Its storage can't be reached. */
export class TraceStoreOfflineError extends TraceStoreError {
  constructor() {
    super('offline')
  }
}

/** It broke off a call. It may have stopped, or what it was sent stopped it. */
export class TraceStoreLostError extends TraceStoreError {
  constructor() {
    super('failed')
  }
}
