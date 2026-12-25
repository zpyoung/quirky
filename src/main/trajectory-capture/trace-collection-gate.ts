// The one way in for live activity traces. It is closed, and deliberately has no setting, variable
// or argument that opens it. Observe (`../trace-observation`) owns consent, keys, redaction,
// retention and deletion, so what opens this has to deliver through its `ingest`. That refuses an
// event without the scope handles its `openCollection` gives, which this grant can't carry yet.

import type { TrajectoryConsumer } from '../../packages/plugin-sdk/trajectory'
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
  /** An opaque token for the project, never its path. */
  project: string
  /** Secret, one per project, and replaced when the project's traces are deleted. */
  fingerprintKey: string
  consumer: Pick<TrajectoryConsumer, 'accept'>
  recordToolDetails?(details: readonly TraceToolDetail[]): void
}

/** Read again for every delivery, so withdrawing a grant stops a running chat. */
export type TraceCollectionGate = (scope: TraceCollectionScope) => TraceCollectionGrant | null

export const traceCollectionGate: TraceCollectionGate = () => null
