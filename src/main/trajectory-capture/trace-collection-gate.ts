// Who lets a chat's activity be recorded. The host that owns the chat answers, for every delivery.

import type { TrajectoryEvent, TrajectoryReceipt } from '../../packages/plugin-sdk/trajectory'
import type { TrajectoryFact } from '../../shared/harness-bridge/trajectory-module-contract'

export type TraceCollectionScope = {
  host: string
  workspace: string
  session: string
  agent: string
}

/** What a call's event can't hold, by event ID. */
export type TraceToolDetail = NonNullable<TrajectoryFact['tool']> & { event: string }

export type TraceCollectionGrant = {
  /** What events call the project, host and chat. Opaque, never a path. */
  scope: { project: string; host: string; session: string }
  /** Secret, one per collection, and replaced when that one closes. */
  fingerprintKey: string
  /** One receipt per event, or null when collection ended meanwhile and nothing was kept. */
  accept(
    events: readonly TrajectoryEvent[]
  ): Promise<readonly { status: TrajectoryReceipt['status'] }[] | null>
  recordToolDetails?(details: readonly TraceToolDetail[]): void
}

/** Null while nothing may be collected. */
export type TraceCollectionGate = (
  scope: TraceCollectionScope
) => TraceCollectionGrant | null | Promise<TraceCollectionGrant | null>
