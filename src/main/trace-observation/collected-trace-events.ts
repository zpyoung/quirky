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
  /** The place in the store of the newest event read, for the next read to go on from. */
  position: number
}

/** A chat's own events that came after an earlier read of the same collection. */
export type ChatTraceSince = Pick<CollectedTrace, 'collection' | 'position'>

/** Every event of a collection, or of one run in it, that came after a position, with its context.
 *  Read in steps that let other work go on. */
export async function collectedTraceEvents(
  store: TraceEventStore,
  collection: string,
  {
    receivedSince = 0,
    run,
    after = 0
  }: { receivedSince?: number; run?: string; after?: number } = {}
): Promise<Pick<CollectedTrace, 'events' | 'position'>> {
  const events: TrajectoryEvent[] = []
  let position = after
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
  return { events: events.filter((event, at) => newest.get(event.id) === at), position }
}
