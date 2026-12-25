import { z } from 'zod'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { settleDelivery } from '../../packages/plugin-sdk/trajectory-delivery'
import type { TraceReceipt } from '../../shared/trace-observation'
import { withReentrantImmediateTransaction } from '../fork-heimdall/transaction-scope'
import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import {
  discardDeletedBytes,
  openTraceDatabase,
  rebuildWithoutDeletedBytes
} from './trace-database'
import { eventOf, heldTraceEvent, integer, withStoredContext } from './trace-event-row'
import { EXPORT_LEDGER_SCHEMA, PLACES_OTHERS, TraceExportLedger } from './trace-export-ledger'
import { SEQUENCE_LEDGER_SCHEMA, TraceSequenceLedger } from './trace-sequence-ledger'
import type { HeldTraceEvent } from './trace-store-adapter'

// Row, index and page overhead, so the byte limit follows the file and not just the JSON.
const ROW_OVERHEAD_BYTES = 1024
const PRUNE_STEP = 256
const ERASE_STEP = 256

const SCHEMA = `
CREATE TABLE event (
  position INTEGER PRIMARY KEY AUTOINCREMENT,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  run TEXT NOT NULL,
  tag BLOB NOT NULL,
  received_at INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  fact TEXT NOT NULL,
  body TEXT NOT NULL,
  UNIQUE (collection, id)
);
CREATE INDEX event_order ON event (collection, position);
CREATE INDEX event_age ON event (collection, received_at);
CREATE TABLE tally (
  collection TEXT PRIMARY KEY,
  events INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE export_position (
  store TEXT NOT NULL,
  collection TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (store, collection)
);
`

// Apart from the event, so an older build still reads every event here, and still removes both.
const CONTEXT_SCHEMA = `
CREATE TABLE IF NOT EXISTS event_context (position INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS event_context_removal AFTER DELETE ON event
  BEGIN DELETE FROM event_context WHERE position = OLD.position; END;
`

const REMOVAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS newest_removal (
  collection TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
);
`

export type TraceTally = {
  events: number
  bytes: number
  /** Deliveries not kept: malformed, unsupported, out of scope or conflicting. */
  refused: number
  /** Events dropped by the time or byte limit. */
  removed: number
}

const EMPTY_TALLY: TraceTally = { events: 0, bytes: 0, refused: 0, removed: 0 }

/** Sanitized events only. The export queue is a position in them, so it never copies a payload. */
export class TraceEventStore {
  readonly exports: TraceExportLedger
  readonly sequences: TraceSequenceLedger

  private constructor(private readonly db: Database) {
    this.exports = new TraceExportLedger(db)
    this.sequences = new TraceSequenceLedger(db)
  }

  static open(path: string): TraceEventStore {
    return new TraceEventStore(
      openTraceDatabase(
        path,
        1,
        SCHEMA,
        `${EXPORT_LEDGER_SCHEMA}${SEQUENCE_LEDGER_SCHEMA}${CONTEXT_SCHEMA}${REMOVAL_SCHEMA}`
      )
    )
  }

  transact<T>(run: () => T): T {
    return withReentrantImmediateTransaction(this.db, run)
  }

  hold(
    collection: string,
    { context, ...event }: TrajectoryEvent,
    tag: Buffer,
    receivedAt: number
  ): Pick<TraceReceipt, 'status' | 'reason'> {
    const current = this.db
      .prepare('SELECT body, bytes FROM event WHERE collection = ? AND id = ?')
      .get(collection, event.id)
    const { status } = settleDelivery(current ? eventOf(current) : null, event)
    if (status !== 'accepted' && status !== 'revised') {
      return { status, reason: status === 'rejected' ? 'revision_conflict' : null }
    }
    const body = JSON.stringify(event)
    const contextBody = context ? JSON.stringify(context) : ''
    const bytes = Buffer.byteLength(body) + Buffer.byteLength(contextBody) + ROW_OVERHEAD_BYTES
    // A new position, so a reader already past the older revision still meets this one.
    this.db.prepare('DELETE FROM event WHERE collection = ? AND id = ?').run(collection, event.id)
    this.db
      .prepare(
        // `fact` is unused, but files at schema version 1 require it.
        `INSERT INTO event (collection, id, revision, run, tag, received_at, bytes, fact, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`
      )
      .run(collection, event.id, event.revision, event.scope.run, tag, receivedAt, bytes, body)
    if (context) {
      this.db
        .prepare(
          `INSERT INTO event_context (position, body)
           SELECT position, ? FROM event WHERE collection = ? AND id = ?`
        )
        .run(contextBody, collection, event.id)
    }
    this.add(collection, {
      events: current ? 0 : 1,
      bytes: bytes - (current ? integer(current, 'bytes') : 0)
    })
    return { status, reason: null }
  }

  countRefused(collection: string, refused: number): void {
    this.add(collection, { refused })
  }

  tally(collection: string): TraceTally {
    const row = this.db
      .prepare('SELECT events, bytes, refused, removed FROM tally WHERE collection = ?')
      .get(collection)
    return row
      ? {
          events: integer(row, 'events'),
          bytes: integer(row, 'bytes'),
          refused: integer(row, 'refused'),
          removed: integer(row, 'removed')
        }
      : EMPTY_TALLY
  }

  after(
    collection: string,
    position: number,
    {
      limit,
      run = null,
      receivedSince
    }: { limit: number; run?: string | null; receivedSince: number }
  ): HeldTraceEvent[] {
    return this.db
      .prepare(
        `SELECT position, received_at, body FROM event
         WHERE collection = ?1 AND position > ?2 AND received_at >= ?3 AND (?4 IS NULL OR run = ?4)
         ORDER BY position LIMIT ?5`
      )
      .all(collection, position, receivedSince, run, limit)
      .map(heldTraceEvent)
  }

  /** Where to read on from for everything that came since a time, without the events before it. */
  positionBefore(collection: string, receivedSince: number): number {
    const row = this.db
      .prepare(
        `SELECT coalesce(min(position) - 1, ${Number.MAX_SAFE_INTEGER}) AS before
         FROM event INDEXED BY event_age WHERE collection = ? AND received_at >= ?`
      )
      .get(collection, receivedSince)
    return row ? integer(row, 'before') : 0
  }

  /** Whether the limits have left everything that came since then. */
  keptSince(collection: string, receivedSince: number): boolean {
    return (
      this.db
        .prepare('SELECT 1 AS found FROM newest_removal WHERE collection = ? AND received_at >= ?')
        .get(collection, receivedSince) === undefined
    )
  }

  /** Changes with every event of the collection that comes, is revised or goes. */
  revision(collection: string): string {
    const newest = this.db
      .prepare('SELECT max(position) AS position FROM event WHERE collection = ?')
      .get(collection)
    const { events, bytes, removed } = this.tally(collection)
    return JSON.stringify([newest?.position ?? null, events, bytes, removed])
  }

  /** The first and last place each run has now. Either moves when events of it come or go. */
  runBounds(collection: string): Map<string, string> {
    const rows = this.db
      .prepare(
        'SELECT run, min(position) AS first, max(position) AS last FROM event WHERE collection = ? GROUP BY run'
      )
      .all(collection)
    return new Map(rows.map((row) => [String(row.run), `${row.first}-${row.last}`]))
  }

  /** Events of one collection as `after` gave them, with what stood in the context of each. */
  withContexts(collection: string, held: readonly HeldTraceEvent[]): HeldTraceEvent[] {
    const bodies = new Map(
      this.db
        .prepare(
          `SELECT stored.position, stored.body FROM event_context AS stored
           JOIN event ON event.position = stored.position
           WHERE event.collection = ? AND stored.position BETWEEN ? AND ?`
        )
        .all(collection, held[0]?.position ?? 0, held.at(-1)?.position ?? 0)
        .map((row) => [integer(row, 'position'), row])
    )
    return held.map((one) => {
      const row = bodies.get(one.position)
      return row ? { ...one, event: withStoredContext(one.event, row) } : one
    })
  }

  /**
   * The oldest events of these collections past either limit, one step at a time. The size limit spares
   * the launch that the rest of an attempt hangs on, which is due once nothing else of it is held.
   */
  pastLimits(
    collections: readonly string[],
    { receivedSince, maxBytes }: { receivedSince: number; maxBytes: number }
  ): { positions: number[]; tags: Buffer[] } {
    const held = collections.reduce((sum, id) => sum + this.tally(id).bytes, 0)
    if (held <= maxBytes && !collections.some((id) => this.hasOlderThan(id, receivedSince))) {
      return { positions: [], tags: [] }
    }
    const oldest = this.db
      .prepare(
        // Any other index reads every event of the history here, on each delivery.
        `SELECT position, tag, bytes, received_at FROM event INDEXED BY event_age
         WHERE collection IN (${collections.map(() => '?').join(', ')})
           AND (received_at < ? OR NOT ${PLACES_OTHERS})
         ORDER BY received_at, position LIMIT ${PRUNE_STEP}`
      )
      .all(...collections, receivedSince)
    let excess = held - maxBytes
    const past = oldest.filter((row) => {
      const remove = excess > 0 || integer(row, 'received_at') < receivedSince
      excess -= remove ? integer(row, 'bytes') : 0
      return remove
    })
    return {
      positions: past.map((row) => integer(row, 'position')),
      tags: past.map(tagOf)
    }
  }

  private hasOlderThan(collection: string, receivedSince: number): boolean {
    return (
      this.db
        .prepare('SELECT 1 AS found FROM event WHERE collection = ? AND received_at < ? LIMIT 1')
        .get(collection, receivedSince) !== undefined
    )
  }

  remove(positions: readonly number[]): void {
    this.transact(() => {
      for (const position of positions) {
        const row = this.db
          .prepare('SELECT collection, bytes, received_at FROM event WHERE position = ?')
          .get(position)
        if (row) {
          const collection = z.string().parse(row.collection)
          this.exports.noteRemoval(collection, position)
          this.db.prepare('DELETE FROM event WHERE position = ?').run(position)
          this.db
            .prepare(
              `INSERT INTO newest_removal (collection, received_at) VALUES (?, ?)
               ON CONFLICT (collection) DO UPDATE SET
                 received_at = max(received_at, excluded.received_at)`
            )
            .run(collection, integer(row, 'received_at'))
          this.add(collection, {
            events: -1,
            bytes: -integer(row, 'bytes'),
            removed: 1
          })
        }
      }
    })
  }

  tags(collections: readonly string[]): Buffer[] {
    return collections.flatMap((id) =>
      this.db
        .prepare('SELECT tag FROM event INDEXED BY event_order WHERE collection = ?')
        .all(id)
        .map(tagOf)
    )
  }

  /** Deletes some of these collections' events. False when none are left. */
  eraseSome(collections: readonly string[]): boolean {
    return collections.some((id) => {
      const { changes } = this.db
        .prepare(
          `DELETE FROM event WHERE position IN (
             SELECT position FROM event INDEXED BY event_order
             WHERE collection = ? ORDER BY position LIMIT ${ERASE_STEP}
           )`
        )
        .run(id)
      return Number(changes) > 0
    })
  }

  /** Returns only when the bytes are gone from the file and its log. */
  purge(collections: readonly string[]): void {
    this.forget(collections)
    rebuildWithoutDeletedBytes(this.db)
  }

  forget(collections: readonly string[]): void {
    this.transact(() => {
      for (const id of collections) {
        this.db.prepare('DELETE FROM event WHERE collection = ?').run(id)
        this.db.prepare('DELETE FROM tally WHERE collection = ?').run(id)
        this.db.prepare('DELETE FROM newest_removal WHERE collection = ?').run(id)
        this.exports.forget(id)
        this.sequences.forget(id)
      }
    })
  }

  discardDeletedBytes(): void {
    discardDeletedBytes(this.db)
  }

  close(): void {
    this.db.close()
  }

  private add(collection: string, change: Partial<TraceTally>): void {
    const { events = 0, bytes = 0, refused = 0, removed = 0 } = change
    this.db
      .prepare(
        `INSERT INTO tally (collection, events, bytes, refused, removed) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (collection) DO UPDATE SET
           events = events + excluded.events, bytes = bytes + excluded.bytes,
           refused = refused + excluded.refused, removed = removed + excluded.removed`
      )
      .run(collection, events, bytes, refused, removed)
  }
}

function tagOf(row: SqliteRow): Buffer {
  return Buffer.from(z.instanceof(Uint8Array).parse(row.tag))
}
