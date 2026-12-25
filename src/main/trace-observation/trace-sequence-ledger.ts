import { isTrajectoryUnknown, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type Database from '../sqlite/sync-database'
import { integer } from './trace-event-row'

/** Runs of sequences that arrived. They outlive the events, so a revision or a limit is no hole. */
export const SEQUENCE_LEDGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS sequence_run (
  collection TEXT NOT NULL,
  source TEXT NOT NULL,
  epoch TEXT NOT NULL,
  first INTEGER NOT NULL,
  last INTEGER NOT NULL,
  PRIMARY KEY (collection, source, epoch, first)
) WITHOUT ROWID;
DELETE FROM sequence_run WHERE collection NOT IN (SELECT collection FROM tally);
`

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
