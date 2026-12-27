import {
  TRACE_POLICY_VERSION,
  type TraceDeletion,
  type TraceExport,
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

/**
 * The stored project handle a grant's events are collected under, for scope matching.
 * Null when no such grant exists; empty when it exists but its key is unresolvable, so
 * callers fail closed (invalidate all) instead of trusting a raw project name.
 */
export function traceScopeHandle(
  control: TraceControlStore | null,
  storedName: (collection: string, given: string) => string,
  project: string,
  agent: string
): string | null {
  try {
    const grant = control?.scope(project, agent)
    if (!grant) {
      return null
    }
    return grant.collection ? storedName(grant.collection, grant.project) : ''
  } catch {
    return ''
  }
}

const isoTime = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString()

type StoreStandings = Pick<
  TraceStoreDispatch,
  'holdings' | 'isConnected' | 'keepsDeletedBytes' | 'standing'
>

export function describeTraceScope(
  scope: TraceScopeRecord,
  control: TraceControlStore,
  events: TraceEventStore | null,
  stores: StoreStandings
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
    lost: events &&
      tallies && {
        refused: tallies.reduce((sum, tally) => sum + tally.refused, 0),
        removed: tallies.reduce((sum, tally) => sum + tally.removed, 0),
        missing: collections.reduce((sum, { id }) => sum + events.sequences.missing(id), 0)
      },
    ...(events ? { exports: describeExports(scope, control, events, stores) } : {}),
    deletions: control
      .purges(scope.id)
      .toReversed()
      .map((purge) => describePurge(purge, stores))
  }
}

/** Each store the grant names, or that got something while an earlier one did. */
function describeExports(
  scope: TraceScopeRecord,
  control: TraceControlStore,
  events: TraceEventStore,
  stores: StoreStandings
): TraceExport[] {
  const collections = control.collections(scope.id).map(({ id }) => id)
  const names = new Set([...scope.exportTo, ...collections.flatMap((id) => control.exposedTo(id))])
  return [...names].sort().map((store) => {
    const { lastFailure, retryAt } = stores.standing(store)
    const total: TraceExport = {
      store,
      waiting: 0,
      delivered: 0,
      refused: 0,
      unsent: 0,
      lastFailure,
      retryAt: isoTime(retryAt)
    }
    for (const collection of collections) {
      const tally = events.exports.tally(store, collection)
      if (tally) {
        const isSending = isObserving(scope) && collection === scope.collection
        total.waiting += isSending ? tally.waiting : 0
        total.delivered += tally.delivered
        total.refused += tally.refused
        total.unsent += tally.unsent + (isSending ? 0 : tally.waiting)
      }
    }
    return total
  })
}

function describePurge(purge: TracePurgeRecord, stores: StoreStandings): TraceDeletion {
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
        ...(stores.keepsDeletedBytes(store) ? { keepsDeletedBytes: true as const } : {}),
        lastFailure:
          acknowledgedAt === null && !isHost && !stores.isConnected(store) ? 'offline' : lastFailure
      }
    })
  }
}
