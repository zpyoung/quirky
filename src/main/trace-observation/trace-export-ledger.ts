import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { withReentrantImmediateTransaction } from '../fork-heimdall/transaction-scope'
import type Database from '../sqlite/sync-database'
import { heldTraceEvent, integer } from './trace-event-row'
import { isTraceReader } from './trace-readers'
import type { HeldTraceEvent } from './trace-store-adapter'

// Added to databases that older builds made and may open again, so only what they can ignore.
export const EXPORT_LEDGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS export_tally (
  store TEXT NOT NULL,
  collection TEXT NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0,
  unsent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store, collection)
);
CREATE INDEX IF NOT EXISTS event_span ON event (
  collection, json_extract(body, '$.scope.attempt'), json_extract(body, '$.span')
);
CREATE INDEX IF NOT EXISTS event_call ON event (
  collection, coalesce(json_extract(body, '$.call'), json_extract(body, '$.inference'))
);
CREATE INDEX IF NOT EXISTS event_attempt_edge ON event (
  collection, json_extract(body, '$.scope.attempt'), json_extract(body, '$.type'), position
) WHERE json_extract(body, '$.type') IN ('launch', 'settlement');
DELETE FROM export_tally WHERE collection NOT IN (SELECT collection FROM tally);
`

/** True of an `event` that is its attempt's first launch, while anything else of the attempt is held. */
export const PLACES_OTHERS = `(
  json_extract(body, '$.type') = 'launch'
  AND position = (
    SELECT MIN(launch.position) FROM event AS launch
    WHERE launch.collection = event.collection
      AND json_extract(launch.body, '$.scope.attempt') = json_extract(event.body, '$.scope.attempt')
      AND json_extract(launch.body, '$.type') = 'launch'
      AND json_extract(launch.body, '$.type') IN ('launch', 'settlement')
  )
  AND EXISTS (
    SELECT 1 FROM event AS other
    WHERE other.collection = event.collection AND other.position <> event.position
      AND json_extract(other.body, '$.scope.attempt') = json_extract(event.body, '$.scope.attempt')
  )
)`

const COLUMNS = 'SELECT position, received_at, body FROM event WHERE collection = ?1'
const IN_ATTEMPT = "json_extract(body, '$.scope.attempt') = ?2"
const TYPE = "json_extract(body, '$.type')"
const QUERIES = {
  span: `${COLUMNS} AND ${IN_ATTEMPT} AND json_extract(body, '$.span') = ?3`,
  call: `${COLUMNS} AND coalesce(json_extract(body, '$.call'), json_extract(body, '$.inference')) = ?3
    AND ${IN_ATTEMPT}`,
  first: `${COLUMNS} AND position = (
    SELECT MIN(position) FROM event INDEXED BY event_span WHERE collection = ?1 AND ${IN_ATTEMPT}
  ) AND json_extract(body, '$.scope.attempt') = ?3`,
  start: `${COLUMNS} AND ${IN_ATTEMPT} AND ${TYPE} = ?3 AND ${TYPE} IN ('launch', 'settlement')
    ORDER BY position LIMIT 1`,
  end: `${COLUMNS} AND ${IN_ATTEMPT} AND ${TYPE} = ?3 AND ${TYPE} IN ('launch', 'settlement')
    ORDER BY position DESC LIMIT 1`
}

type ExportTally = { delivered: number; refused: number; unsent: number }

/** How far each store has read the events, which are their own queue, and what it never got. */
export class TraceExportLedger {
  constructor(private readonly db: Database) {}

  /** Call before the first delivery, so that what the limits remove before it is counted. */
  begin(store: string, collection: string): void {
    // Nothing waits in a queue for a store that asks.
    if (isTraceReader(store)) {
      return
    }
    for (const table of ['export_position', 'export_tally']) {
      const [columns, values] =
        table === 'export_position'
          ? ['store, collection, position', '?, ?, 0']
          : ['store, collection', '?, ?']
      this.db
        .prepare(`INSERT OR IGNORE INTO ${table} (${columns}) VALUES (${values})`)
        .run(store, collection)
    }
  }

  sentThrough(store: string, collection: string): number {
    const row = this.db
      .prepare('SELECT position FROM export_position WHERE store = ? AND collection = ?')
      .get(store, collection)
    return row ? integer(row, 'position') : 0
  }

  noteSent(
    store: string,
    collection: string,
    position: number,
    { delivered = 0, refused = 0, unsent = 0 }: Partial<ExportTally>
  ): void {
    // A quit in between would move past events that no count then has.
    withReentrantImmediateTransaction(this.db, () => {
      this.begin(store, collection)
      this.db
        .prepare('UPDATE export_position SET position = ? WHERE store = ? AND collection = ?')
        .run(position, store, collection)
      this.db
        .prepare(
          `UPDATE export_tally SET delivered = delivered + ?, refused = refused + ?, unsent = unsent + ?
           WHERE store = ? AND collection = ?`
        )
        .run(delivered, refused, unsent, store, collection)
    })
  }

  /** Call while the event is still there. */
  noteRemoval(collection: string, position: number): void {
    this.db
      .prepare(
        `UPDATE export_tally SET unsent = unsent + 1 WHERE collection = ?1 AND store IN (
           SELECT store FROM export_position WHERE collection = ?1 AND position < ?2
         )`
      )
      .run(collection, position)
  }

  /** Null for a store that was never due anything from this collection. */
  tally(store: string, collection: string): (ExportTally & { waiting: number }) | null {
    const row = this.db
      .prepare(
        'SELECT delivered, refused, unsent FROM export_tally WHERE store = ? AND collection = ?'
      )
      .get(store, collection)
    const waiting = this.db
      .prepare('SELECT COUNT(*) AS n FROM event WHERE collection = ? AND position > ?')
      .get(collection, this.sentThrough(store, collection))
    return row
      ? {
          delivered: integer(row, 'delivered'),
          refused: integer(row, 'refused'),
          unsent: integer(row, 'unsent'),
          waiting: waiting ? integer(waiting, 'n') : 0
        }
      : null
  }

  forget(collection: string): void {
    this.db.prepare('DELETE FROM export_position WHERE collection = ?').run(collection)
    this.db.prepare('DELETE FROM export_tally WHERE collection = ?').run(collection)
  }

  /** Everything held of the spans of `events`, and what places those in their attempt. */
  related(collection: string, events: readonly TrajectoryEvent[]): HeldTraceEvent[] {
    const found = new Map<number, HeldTraceEvent>()
    const asked = new Set<string>()
    const find = (query: keyof typeof QUERIES, attempt: string, value: unknown) => {
      const key = JSON.stringify([query, attempt, value])
      if (typeof value !== 'string' || asked.has(key)) {
        return
      }
      asked.add(key)
      for (const row of this.db.prepare(QUERIES[query]).all(collection, attempt, value)) {
        const held = heldTraceEvent(row)
        found.set(held.position, held)
      }
    }
    for (const event of events) {
      const { attempt } = event.scope
      find('first', attempt, attempt)
      find('start', attempt, 'launch')
      find('end', attempt, 'settlement')
      find('span', attempt, event.span)
      find('span', attempt, event.parentSpan)
    }
    const repeats = Array.from(found.values(), ({ event }) => event)
    for (const event of repeats) {
      if ('retryOf' in event) {
        find('call', event.scope.attempt, event.retryOf)
      }
    }
    return [...found.values()].sort((left, right) => left.position - right.position)
  }
}
