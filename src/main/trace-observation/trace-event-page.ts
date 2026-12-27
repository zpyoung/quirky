import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceScopeRecord } from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'
import { TraceObservationError } from './trace-observation-error'

/** Events not kept, removed by a limit, or that never arrived. */
export type TraceCoverage = { refused: number; removed: number; missing: number }

export type TraceReadQuery = {
  collection?: string
  run?: string
  cursor?: string
  limit: number
}

export type TracePage =
  | {
      status: 'page'
      collection: string
      policyVersion: number
      events: TrajectoryEvent[]
      /** The `context` of these events by event ID. An older client would refuse one inside an event. */
      contexts: Record<string, NonNullable<TrajectoryEvent['context']>>
      cursor: string
      more: boolean
      /** What the collection had but this page can't show. */
      coverage: TraceCoverage
    }
  | { status: 'reset'; reason: 'unknown_cursor' }

export function traceCoverage(events: TraceEventStore, collection: string): TraceCoverage {
  const { refused, removed } = events.tally(collection)
  return { refused, removed, missing: events.sequences.missing(collection) }
}

function cursorPosition(cursor: string, collection: string): number | null {
  const position = cursor.startsWith(`${collection}.`) ? cursor.slice(collection.length + 1) : ''
  return /^\d{1,15}$/.test(position) ? Number(position) : null
}

/** A cursor that names no place in this collection is answered with a reset. */
export function traceEventPage(
  events: TraceEventStore,
  collection: string,
  query: TraceReadQuery,
  { policyVersion, receivedSince }: { policyVersion: number; receivedSince: number }
): TracePage {
  const from = query.cursor === undefined ? 0 : cursorPosition(query.cursor, collection)
  if (from === null) {
    return { status: 'reset', reason: 'unknown_cursor' }
  }
  const rows = events.after(collection, from, {
    limit: query.limit + 1,
    run: query.run,
    receivedSince
  })
  const shown = events.withContexts(collection, rows.slice(0, query.limit))
  return {
    status: 'page',
    collection,
    policyVersion,
    events: shown.map(({ event: { context: _context, ...event } }) => event),
    contexts: Object.fromEntries(
      shown.flatMap(({ event }) => (event.context ? [[event.id, event.context]] : []))
    ),
    cursor: `${collection}.${shown.at(-1)?.position ?? from}`,
    more: rows.length > shown.length,
    coverage: traceCoverage(events, collection)
  }
}

/** One page of a collection at the grant's policy version, from `receivedSinceMs` on. */
export function tracePageOf(
  store: TraceEventStore | null,
  grant: TraceScopeRecord,
  collection: string,
  query: TraceReadQuery,
  options: { receivedSince: number }
): TracePage {
  if (!store) {
    throw new TraceObservationError('storage_unavailable')
  }
  return traceEventPage(store, collection, query, {
    policyVersion: grant.policyVersion,
    receivedSince: options.receivedSince
  })
}
