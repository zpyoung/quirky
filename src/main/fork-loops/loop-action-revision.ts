import type Database from '../sqlite/sync-database'

/**
 * Makes the host refuse an action read before this change. Call it in the transaction that changes
 * what a paused loop waits for without changing the loop's own row.
 */
export function moveActionRevision(db: Database.Database, loopId: string): void {
  db.prepare('UPDATE loops SET action_revision = action_revision + 1 WHERE id = ?').run(loopId)
}
