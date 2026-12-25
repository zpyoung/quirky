// The one way in for live activity traces. It stays closed until the consent, redaction, retention
// and deletion policy exists, and deliberately has no setting, variable or argument that opens it.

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
