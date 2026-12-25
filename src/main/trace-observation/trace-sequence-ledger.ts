import { isTrajectoryUnknown, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type Database from '../sqlite/sync-database'
import { integer } from './trace-event-row'

const NOTE_STORED = `
DELETE FROM sequence_noted;
INSERT INTO sequence_noted SELECT coalesce(max(position), 0) FROM event;
`

/** Runs of sequences that arrived. They outlive the events, so a revision or a limit is no hole. An
 *  older build stores events without noting them, so on each open nothing up to those is a hole. */
export const SEQUENCE_LEDGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS sequence_run (
  collection TEXT NOT NULL,
  source TEXT NOT NULL,
  epoch TEXT NOT NULL,
  first INTEGER NOT NULL,
  last INTEGER NOT NULL,
  PRIMARY KEY (collection, source, epoch, first)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sequence_noted (position INTEGER NOT NULL);
DELETE FROM sequence_run WHERE collection NOT IN (SELECT collection FROM tally);
INSERT INTO sequence_run (collection, source, epoch, first, last)
  SELECT collection, source, epoch, 1, max(newest, coalesce((
    SELECT max(run.last) FROM sequence_run AS run
    WHERE run.collection = older.collection AND run.source = older.source
      AND run.epoch = older.epoch AND run.first <= newest + 1
  ), 0))
  FROM (
    SELECT collection, json_extract(body, '$.source.id') AS source,
      json_extract(body, '$.source.epoch') AS epoch,
      max(json_extract(body, '$.source.sequence')) AS newest
    FROM event
    WHERE position > (SELECT coalesce(max(position), 0) FROM sequence_noted)
      AND json_type(body, '$.source.sequence') = 'integer'
    GROUP BY 1, 2, 3
  ) AS older
  WHERE true
  ON CONFLICT DO UPDATE SET last = excluded.last;
DELETE FROM sequence_run WHERE EXISTS (
  SELECT 1 FROM sequence_run AS whole
  WHERE whole.collection = sequence_run.collection AND whole.source = sequence_run.source
    AND whole.epoch = sequence_run.epoch AND whole.first < sequence_run.first
    AND whole.last >= sequence_run.first
);
${NOTE_STORED}`

const OF_EPOCH = 'collection = ?1 AND source = ?2 AND epoch = ?3'

export class TraceSequenceLedger {
  constructor(private readonly db: Database) {}

  see(collection: string, { source }: TrajectoryEvent): void {
    const { id, epoch, sequence } = source
    if (isTrajectoryUnknown(sequence)) {
      return
    }
    const before = this.db
      .prepare(
        `SELECT first, last FROM sequence_run
         WHERE ${OF_EPOCH} AND first <= ?4 ORDER BY first DESC LIMIT 1`
      )
      .get(collection, id, epoch, sequence)
    if (before && integer(before, 'last') >= sequence) {
      return
    }
    const after = this.db
      .prepare(`SELECT first, last FROM sequence_run WHERE ${OF_EPOCH} AND first = ?4`)
      .get(collection, id, epoch, sequence + 1)
    const continues = before !== undefined && integer(before, 'last') === sequence - 1
    if (after) {
      this.db
        .prepare(`DELETE FROM sequence_run WHERE ${OF_EPOCH} AND first = ?4`)
        .run(collection, id, epoch, sequence + 1)
    }
    this.db
      .prepare(
        `INSERT INTO sequence_run (collection, source, epoch, first, last) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET last = excluded.last`
      )
      .run(
        collection,
        id,
        epoch,
        continues ? integer(before, 'first') : sequence,
        after ? integer(after, 'last') : sequence
      )
  }

  /** Call in the transaction that stored what was seen. */
  noteStored(): void {
    this.db.exec(NOTE_STORED)
  }

  /** Counted from 1 to the newest of each epoch. A lost tail can't show. */
  missing(collection: string): number {
    const row = this.db
      .prepare(
        `SELECT coalesce(sum(newest - arrived), 0) AS missing FROM (
           SELECT max(last) AS newest, sum(last - first + 1) AS arrived
           FROM sequence_run WHERE collection = ? GROUP BY source, epoch
         )`
      )
      .get(collection)
    return row ? integer(row, 'missing') : 0
  }

  forget(collection: string): void {
    this.db.prepare('DELETE FROM sequence_run WHERE collection = ?').run(collection)
  }
}
