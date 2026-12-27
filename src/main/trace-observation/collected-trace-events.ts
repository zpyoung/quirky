import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceControlStore, TraceScopeRecord } from './trace-control-store'
import { traceCoverage, type TraceCoverage } from './trace-event-page'
import type { TraceEventStore } from './trace-event-store'
import { TraceObservationError } from './trace-observation-error'
import { isObserving } from './trace-observation-status'

const PAGE = 256

/** One collection as a derived view needs it: each event once, in the order it was last revised. */
export type CollectedTrace = {
  collection: string
  events: TrajectoryEvent[]
  /** What these events call the chat that was asked for. Null for a whole project. */
  session: string | null
  coverage: TraceCoverage
  /** The grant no longer observes this collection (stopped, rotated or closed): history stays readable by a person, but no current advice may rest on it. */
  revoked: boolean
}

/** Whether this is the end of a turn that was under way when its collection began. What it did before
 *  is in no event, and no sequence shows the hole. */
export function endsPartlyCollectedTurn({ coverage, ...event }: TrajectoryEvent): boolean {
  return (
    event.type === 'settlement' &&
    event.target === 'turn' &&
    coverage.missing.includes('capture_started_late')
  )
}

/** The newest listed collection under the current grant, or null when it is gone or the grant rotated. */
export function collectionStanding(
  control: TraceControlStore,
  grant: TraceScopeRecord,
  collection: string
): { revoked: boolean } | null {
  const current = control.scope(grant.project, grant.agent)
  if (!current || current.id !== grant.id) {
    return null
  }
  const record = control.collections(current.id).find(({ id }) => id === collection)
  return record ? { revoked: !isObserving(current) || record.closedAt !== null } : null
}

/** The named collection of a grant, or the newest when none is named. */
export function namedCollectionOf(
  control: TraceControlStore,
  grant: TraceScopeRecord,
  named: string | undefined
): string {
  const collection = named
    ? control.collections(grant.id).find(({ id }) => id === named)
    : control.collections(grant.id)[0]
  if (!collection) {
    throw new TraceObservationError('collection_closed')
  }
  return collection.id
}

/** One collection for a report, rechecked against the current grant after the read itself. */
export async function collectTrace(
  store: TraceEventStore,
  control: TraceControlStore | null,
  grant: TraceScopeRecord,
  collection: string,
  session: string | null,
  { run, receivedSince = 0 }: { run?: string; receivedSince?: number } = {}
) {
  const events = await collectedTraceEvents(store, collection, { run, receivedSince })
  // An erase during the read takes back what was read; closure and policy are rechecked after it.
  const standing = control === null ? null : collectionStanding(control, grant, collection)
  if (standing === null) {
    throw new TraceObservationError('collection_closed')
  }
  return {
    collection,
    events,
    session,
    coverage: traceCoverage(store, collection),
    revoked: standing.revoked
  }
}

/** Every event of a collection, or of one run in it, that came since a time, with its context. Read in
 *  steps that let other work go on. */
export async function collectedTraceEvents(
  store: TraceEventStore,
  collection: string,
  { receivedSince = 0, run }: { receivedSince?: number; run?: string } = {}
): Promise<TrajectoryEvent[]> {
  const events: TrajectoryEvent[] = []
  let position = store.positionBefore(collection, receivedSince)
  for (;;) {
    const page = store.after(collection, position, { limit: PAGE, run, receivedSince })
    position = page.at(-1)?.position ?? position
    for (const { event } of store.withContexts(collection, page)) {
      events.push(event)
    }
    if (page.length < PAGE) {
      break
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const newest = new Map(events.map((event, at) => [event.id, at]))
  // One that was revised during the read is here twice.
  return events.filter((event, at) => newest.get(event.id) === at)
}
