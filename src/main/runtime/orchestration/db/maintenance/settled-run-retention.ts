import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { potentiallyLiveRemoteAttachmentSql } from '../federation/remote-attachment-liveness'

export const RETENTION_AGE = '-24 hours'
/**
 * The age a first pass over a database that predates retention keeps instead: its Runs were never
 * swept, and a coordinator that has not reconnected since the restart still reads as gone.
 */
export const FIRST_PASS_RETENTION_AGE = '-7 days'

const recent = (column: string): string => `julianday(${column}) > julianday('now', ?1)`
const expired = (column: string): string => `julianday(${column}) <= julianday('now', ?1)`

export const RETIRED_TASK_BLOCKER_SQL = `(t.status IN ('pending', 'ready', 'dispatched', 'blocked')
  OR ${recent('t.created_at')} OR ${recent('t.completed_at')})`

export const RETIRED_DISPATCH_BLOCKER_SQL = `(d.status IN ('pending', 'dispatched')
  OR ${recent('d.created_at')} OR ${recent('d.dispatched_at')}
  OR ${recent('d.completed_at')} OR ${recent('d.last_heartbeat_at')}
  OR EXISTS (
    SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = d.id
      AND (${potentiallyLiveRemoteAttachmentSql('w.state')} OR ${recent('w.updated_at')}))
  OR EXISTS (
    SELECT 1 FROM remote_dispatch_attachments a WHERE a.dispatch_id = d.id
      AND (${potentiallyLiveRemoteAttachmentSql('a.state')} OR ${recent('a.updated_at')}))
  OR EXISTS (
    SELECT 1 FROM worker_terminal_resources res WHERE res.owner_dispatch_id = d.id
      AND (res.ownership_state IN ('owned', 'transferred') AND res.release_state <> 'released'
        OR ${recent('res.updated_at')}))
  OR EXISTS (
    SELECT 1 FROM worker_terminal_resources moved
    WHERE moved.origin_dispatch_id = d.id AND NOT EXISTS (
      SELECT 1 FROM dispatch_contexts o WHERE o.id = moved.owner_dispatch_id AND o.run_id = d.run_id))
  OR EXISTS (
    SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id AND ${recent('f.updated_at')})
  OR EXISTS (
    SELECT 1 FROM remote_questions q WHERE q.dispatch_id = d.id AND q.status = 'pending')
  OR EXISTS (
    SELECT 1 FROM federation_relay_items i WHERE i.dispatch_id = d.id
      AND (i.acked_at IS NULL OR ${recent('i.acked_at')})))`

export const RETIRED_MESSAGE_BLOCKER_SQL = recent('m.created_at')

export const RETIRED_DELIVERY_BLOCKER_SQL = `(${recent('v.created_at')} OR ${recent('v.acknowledged_at')})`

/**
 * Cheap Run-level and small-table checks; large child tables are paged in the retirement scan. A
 * Run a workstream owns is never retired: the workstream supervisor reads its mailbox for the
 * workstream's whole life and rebinds the Run after restarts.
 */
export const RETIRED_RUN_SHELL_SQL = `
  r.legacy = 0 AND r.home_database = 'this_database' AND r.workstream_id IS NULL
  AND ${expired('r.created_at')} AND ${expired('r.updated_at')}
  AND NOT EXISTS (SELECT 1 FROM legacy_adoptions WHERE legacy_adoptions.adopted_run_id = r.id)
  AND NOT EXISTS (
    SELECT 1 FROM tasks t WHERE t.run_id = r.id
      AND t.status IN ('pending', 'ready', 'dispatched', 'blocked'))
  AND NOT EXISTS (
    SELECT 1 FROM question_threads q WHERE q.run_id = r.id
      AND (q.status = 'pending' OR ${recent('q.created_at')} OR ${recent('q.answered_at')}
        OR ${recent('q.closed_at')}))
  AND NOT EXISTS (
    SELECT 1 FROM decision_gates g WHERE g.run_id = r.id
      AND (g.status = 'pending' OR ${recent('g.created_at')} OR ${recent('g.resolved_at')}))`

// Bound coordinators and unread mail are checked by the caller, which knows who is still live.
export const RETIRED_RUN_SQL = `
  ${RETIRED_RUN_SHELL_SQL}
  AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.run_id = r.id AND ${RETIRED_TASK_BLOCKER_SQL})
  AND NOT EXISTS (
    SELECT 1 FROM dispatch_contexts d WHERE d.run_id = r.id AND ${RETIRED_DISPATCH_BLOCKER_SQL})
  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.run_id = r.id AND ${RETIRED_MESSAGE_BLOCKER_SQL})
  AND NOT EXISTS (
    SELECT 1 FROM deliveries v WHERE v.run_id = r.id AND ${RETIRED_DELIVERY_BLOCKER_SQL})`

const dispatchGone = (column: string): string =>
  `NOT EXISTS (SELECT 1 FROM dispatch_contexts WHERE id = ${column})
   AND NOT EXISTS (SELECT 1 FROM remote_dispatch_attachments WHERE dispatch_id = ${column})`

// Pages by rowid so each step examines at most `maxRows` rows, kept or not.
const sweep = (
  table: string,
  predicate: string,
  maxRows: number
): { table: string; page: string; remove: string; maxRows: number } => ({
  table,
  page: `SELECT rowid AS id, (${predicate}) AS doomed FROM ${table}
    WHERE rowid > ?2 ORDER BY rowid LIMIT ?3`,
  remove: `DELETE FROM ${table} WHERE rowid = ?2 AND (${predicate})`,
  maxRows
})

// Relay cursors continue from their newest row, so each stream keeps it.
const EXPIRED_ROW_SWEEP_SQL = [
  sweep(
    'federation_relay_items',
    `acked_at IS NOT NULL AND ${expired('acked_at')}
     AND EXISTS (
       SELECT 1 FROM federation_relay_items later
       WHERE later.dispatch_id = federation_relay_items.dispatch_id
         AND later.direction = federation_relay_items.direction
         AND later.sequence > federation_relay_items.sequence)`,
    16
  ),
  sweep(
    'worker_terminal_archives',
    // No age: reading it would page through each saved output copy.
    dispatchGone('worker_terminal_archives.dispatch_id'),
    8
  ),
  sweep(
    'worker_terminal_resources',
    `${expired('updated_at')} AND release_state NOT IN ('requested', 'releasing')
     AND ${dispatchGone('worker_terminal_resources.owner_dispatch_id')}
     AND ${dispatchGone('worker_terminal_resources.origin_dispatch_id')}`,
    32
  ),
  sweep(
    'worker_dispatches',
    `${expired('updated_at')} AND NOT ${potentiallyLiveRemoteAttachmentSql('state')}
     AND ${dispatchGone('worker_dispatches.dispatch_id')}`,
    64
  )
]

/**
 * The Runs among the next `limit` after `afterRunId` in id order that are old enough to retire, and
 * where the next page starts. Only Run-level columns are read; retirement checks the rest per Run.
 */
export function listRetiredRunCandidates(
  { db }: OrchestrationDb,
  afterRunId: string,
  limit: number,
  retentionAge = RETENTION_AGE
): { candidates: string[]; next: string | null } {
  const rows = db
    .prepare(
      `SELECT r.id, (r.legacy = 0 AND r.home_database = 'this_database' AND r.workstream_id IS NULL
         AND ${expired('r.created_at')} AND ${expired('r.updated_at')}) AS candidate
       FROM runs r WHERE r.id > ?2 ORDER BY r.id LIMIT ?3`
    )
    .all(retentionAge, afterRunId, limit)
  return {
    candidates: rows.flatMap((row) => (row.candidate ? [String(row.id)] : [])),
    next: rows.length < limit ? null : String(rows.at(-1)!.id)
  }
}

export const EXPIRED_ROW_SWEEPS = EXPIRED_ROW_SWEEP_SQL.length

/**
 * Deletes the rows of one sweep's table, among the next `limit` after `afterRowid`, that outlived
 * their Dispatch or were acked long ago. Returns where the next page starts.
 */
export function deleteExpiredOrchestrationRows(
  { db }: OrchestrationDb,
  sweepIndex: number,
  afterRowid: number,
  limit: number,
  retentionAge = RETENTION_AGE
): number | null {
  const { page, remove, maxRows } = EXPIRED_ROW_SWEEP_SQL[sweepIndex]!
  const rowsPerStep = Math.min(limit, maxRows)
  const rows = db.prepare(page).all(retentionAge, afterRowid, rowsPerStep)
  const next = rows.length < rowsPerStep ? null : Number(rows.at(-1)!.id)
  const doomedIds = rows.flatMap((row) => (row.doomed ? [Number(row.id)] : []))
  if (doomedIds.length === 0) {
    return next
  }
  runLifecycleWriteTransaction(db, 'orchestration_run_retention', () => {
    const deleteRow = db.prepare(remove)
    for (const id of doomedIds) {
      deleteRow.run(retentionAge, id)
    }
  })
  return next
}
