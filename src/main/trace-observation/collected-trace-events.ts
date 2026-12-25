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
}

/** Every event of a collection with its context, read in steps that let other work go on. */
export async function collectedTraceEvents(
  store: TraceEventStore,
  collection: string,
  receivedSince: number
): Promise<TrajectoryEvent[]> {
  const events: TrajectoryEvent[] = []
  let position = 0
  for (;;) {
    const page = store.after(collection, position, { limit: PAGE, receivedSince })
    for (const { event } of store.withContexts(collection, page)) {
      events.push(event)
    }
    if (page.length < PAGE) {
      break
    }
    position = page.at(-1)?.position ?? position
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const newest = new Map(events.map((event, at) => [event.id, at]))
  // One that was revised during the read is here twice.
  return events.filter((event, at) => newest.get(event.id) === at)
}
