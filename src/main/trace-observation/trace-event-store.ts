import { createHash } from 'node:crypto'
import { z } from 'zod'
import { readTrajectoryEvent, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { TraceReceipt } from '../../shared/trace-observation'
import { withReentrantImmediateTransaction } from '../fork-heimdall/transaction-scope'
import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import {
  discardDeletedBytes,
  openTraceDatabase,
  rebuildWithoutDeletedBytes
} from './trace-database'

// Row, index and page overhead, so the byte limit follows the file and not just the JSON.
const ROW_OVERHEAD_BYTES = 256
const PRUNE_STEP = 256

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

export type TraceTally = {
  events: number
  bytes: number
  /** Deliveries not kept: malformed, unsupported, out of scope or conflicting. */
  refused: number
  /** Events dropped by the time or byte limit. */
  removed: number
}

export type TraceEventRow = { position: number; receivedAt: number; event: TrajectoryEvent }

const EMPTY_TALLY: TraceTally = { events: 0, bytes: 0, refused: 0, removed: 0 }

const integer = (row: SqliteRow, name: string): number => z.number().parse(row[name])

/** When, where and how an event was seen can differ between deliveries of one fact. */
function factOf(event: TrajectoryEvent): string {
  const { source: _source, observedAt: _observedAt, provenance: _provenance, ...fact } = event
  // The sanitizer writes every key in one order, so equal facts have equal text.
  return createHash('sha256').update(JSON.stringify(fact)).digest('hex')
}

/** Sanitized events only. The export queue is a position in them, so it never copies a payload. */
export class TraceEventStore {
  private constructor(private readonly db: Database) {}

  static open(path: string): TraceEventStore {
    return new TraceEventStore(openTraceDatabase(path, 1, SCHEMA))
  }

  transact<T>(run: () => T): T {
    return withReentrantImmediateTransaction(this.db, run)
  }

  hold(
    collection: string,
    event: TrajectoryEvent,
    tag: Buffer,
    receivedAt: number
  ): Pick<TraceReceipt, 'status' | 'reason'> {
    const current = this.db
      .prepare('SELECT revision, fact, bytes FROM event WHERE collection = ? AND id = ?')
      .get(collection, event.id)
    const fact = factOf(event)
    if (current && event.revision <= integer(current, 'revision')) {
      if (event.revision < integer(current, 'revision')) {
        return { status: 'superseded', reason: null }
      }
      return current.fact === fact
        ? { status: 'duplicate', reason: null }
        : { status: 'rejected', reason: 'revision_conflict' }
    }
    const body = JSON.stringify(event)
    const bytes = Buffer.byteLength(body) + ROW_OVERHEAD_BYTES
    // A new position, so a reader already past the older revision still meets this one.
    this.db.prepare('DELETE FROM event WHERE collection = ? AND id = ?').run(collection, event.id)
    this.db
      .prepare(
        `INSERT INTO event (collection, id, revision, run, tag, received_at, bytes, fact, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        collection,
        event.id,
        event.revision,
        event.scope.run,
        tag,
        receivedAt,
        bytes,
        fact,
        body
      )
    this.add(collection, {
      events: current ? 0 : 1,
      bytes: bytes - (current ? integer(current, 'bytes') : 0)
    })
    return { status: current ? 'revised' : 'accepted', reason: null }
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
  ): TraceEventRow[] {
    return this.db
      .prepare(
        `SELECT position, received_at, body FROM event
         WHERE collection = ?1 AND position > ?2 AND received_at >= ?3 AND (?4 IS NULL OR run = ?4)
         ORDER BY position LIMIT ?5`
      )
      .all(collection, position, receivedSince, run, limit)
      .map((row) => {
        const read = readTrajectoryEvent(JSON.parse(z.string().parse(row.body)))
        if (read.status !== 'read') {
          throw new Error('trace_event_unreadable')
        }
        return {
          position: integer(row, 'position'),
          receivedAt: integer(row, 'received_at'),
          event: read.event
        }
      })
  }

  /** The oldest events of these collections past either limit, one step at a time. */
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
        `SELECT position, tag, bytes, received_at FROM event
         WHERE collection IN (${collections.map(() => '?').join(', ')})
         ORDER BY received_at, position LIMIT ${PRUNE_STEP}`
      )
      .all(...collections)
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
          .prepare('SELECT collection, bytes FROM event WHERE position = ?')
          .get(position)
        if (row) {
          this.db.prepare('DELETE FROM event WHERE position = ?').run(position)
          this.add(z.string().parse(row.collection), {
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
      this.db.prepare('SELECT tag FROM event WHERE collection = ?').all(id).map(tagOf)
    )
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
        this.db.prepare('DELETE FROM export_position WHERE collection = ?').run(id)
      }
    })
  }

  discardDeletedBytes(): void {
    discardDeletedBytes(this.db)
  }

  exportedThrough(store: string, collection: string): number {
    const row = this.db
      .prepare('SELECT position FROM export_position WHERE store = ? AND collection = ?')
      .get(store, collection)
    return row ? integer(row, 'position') : 0
  }

  noteExported(store: string, collection: string, position: number): void {
    this.db
      .prepare(
        `INSERT INTO export_position (store, collection, position) VALUES (?, ?, ?)
         ON CONFLICT (store, collection) DO UPDATE SET position = excluded.position`
      )
      .run(store, collection, position)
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
