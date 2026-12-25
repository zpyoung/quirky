import {
  TRACE_POLICY_VERSION,
  type TraceDeletion,
  type TraceObservationScope
} from '../../shared/trace-observation'
import {
  HOST_TRACE_STORE,
  type TraceControlStore,
  type TracePurgeRecord,
  type TraceScopeRecord
} from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'
import type { TraceStoreDispatch } from './trace-store-dispatch'

export function isObserving(
  grant: TraceScopeRecord
): grant is TraceScopeRecord & { collection: string } {
  return grant.collection !== null && grant.policyVersion === TRACE_POLICY_VERSION
}

const isoTime = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString()

export function describeTraceScope(
  scope: TraceScopeRecord,
  control: TraceControlStore,
  events: TraceEventStore | null,
  stores: Pick<TraceStoreDispatch, 'holdings' | 'isConnected'>
): TraceObservationScope {
  const collections = control.collections(scope.id)
  const tallies = events && collections.map(({ id }) => events.tally(id))
  return {
    project: scope.project,
    agent: scope.agent,
    state: isObserving(scope) ? 'observing' : scope.collection ? 'needs-consent' : 'stopped',
    policyVersion: scope.policyVersion,
    workspaces: scope.workspaces,
    branches: scope.branches,
    holdouts: scope.holdouts,
    exportTo: scope.exportTo,
    limits: scope.limits,
    collections: collections.map(({ id, openedAt, closedAt }) => ({
      id,
      openedAt: new Date(openedAt).toISOString(),
      closedAt: isoTime(closedAt)
    })),
    stored: tallies && {
      events: tallies.reduce((sum, tally) => sum + tally.events, 0),
      bytes: tallies.reduce((sum, tally) => sum + tally.bytes, 0)
    },
    deletions: control
      .purges(scope.id)
      .toReversed()
      .map((purge) => describePurge(purge, stores))
  }
}

function describePurge(
  purge: TracePurgeRecord,
  stores: Pick<TraceStoreDispatch, 'holdings' | 'isConnected'>
): TraceDeletion {
  return {
    id: purge.id,
    status: purge.stores.every((target) => target.acknowledgedAt !== null) ? 'complete' : 'pending',
    requestedAt: new Date(purge.requestedAt).toISOString(),
    stores: purge.stores.map(({ store, acknowledgedAt, attempts, lastFailure }) => {
      const isHost = store === HOST_TRACE_STORE
      return {
        id: store,
        holds: isHost ? ['queue', 'traces'] : stores.holdings(store),
        acknowledgedAt: isoTime(acknowledgedAt),
        attempts,
        lastFailure:
          acknowledgedAt === null && !isHost && !stores.isConnected(store) ? 'offline' : lastFailure
      }
    })
  }
}
