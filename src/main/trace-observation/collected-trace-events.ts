import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceCoverage } from './trace-event-page'
import type { TraceEventStore } from './trace-event-store'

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
