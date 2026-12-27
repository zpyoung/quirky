import type { TraceControlStore, TraceScopeRecord } from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'

const DAY_MS = 24 * 60 * 60_000

/** The oldest arrival that this grant still keeps. */
export function receivedSince({ limits }: Pick<TraceScopeRecord, 'limits'>, now: number): number {
  return now - limits.maxAgeDays * DAY_MS
}

/** Buries what it removes, so a retry can't bring it back. */
export function removePastLimits(
  control: TraceControlStore,
  events: TraceEventStore,
  scopes: readonly TraceScopeRecord[],
  now: number
): boolean {
  let removed = false
  for (const scope of scopes) {
    const collections = control.collections(scope.id).map(({ id }) => id)
    const limits = { receivedSince: receivedSince(scope, now), maxBytes: scope.limits.maxBytes }
    for (;;) {
      const past = events.pastLimits(collections, limits)
      if (past.positions.length === 0) {
        break
      }
      removed = true
      control.bury(scope.id, past.tags)
      events.remove(past.positions)
    }
  }
  return removed
}

/** A closed collection that a store may still hold stays, so an erase can name it. */
export function forgetEmptyCollections(control: TraceControlStore, events: TraceEventStore): void {
  for (const scope of control.scopes()) {
    const empty = control
      .collections(scope.id)
      .filter(
        ({ id, closedAt }) =>
          closedAt !== null && events.tally(id).events === 0 && control.exposedTo(id).length === 0
      )
      .map(({ id }) => id)
    if (empty.length) {
      events.forget(empty)
      control.forget(empty)
    }
  }
}
