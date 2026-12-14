import type { DatabaseSync } from 'node:sqlite'
import type { IssueActor } from '../issue-types'
import type { IssueWriteScope } from '../issue-store'
import { readNumberOrNull, readText } from '../issues-row-mapping'

export type IssueReservation = {
  holder: 'manual' | 'workflow' | 'review'
  holderRef: string
  expiresAt: number | null
}

/** The row that says who may start work on an issue; an expired manual row counts as absent. */
export function reservationOf(
  db: DatabaseSync,
  issueUid: string,
  now: number
): IssueReservation | null {
  const hold = db
    .prepare('SELECT identity FROM import_holds WHERE issue_uid=? AND resolved_at IS NULL LIMIT 1')
    .get(issueUid)
  if (hold) {
    return { holder: 'review', holderRef: readText(hold, 'identity'), expiresAt: null }
  }
  const row = db
    .prepare(
      'SELECT holder, holder_ref, expires_at FROM issue_work_reservations WHERE issue_uid = ?'
    )
    .get(issueUid)
  if (!row) {
    return null
  }
  const expiresAt = readNumberOrNull(row, 'expires_at')
  const holder = readText(row, 'holder') === 'workflow' ? 'workflow' : 'manual'
  if (holder === 'manual' && expiresAt !== null && expiresAt <= now) {
    return null
  }
  return { holder, holderRef: readText(row, 'holder_ref'), expiresAt }
}

/**
 * Takes the issue for a workflow run in the transaction that moves its step to `launching`.
 * Returns false when a live manual start or another run holds it.
 */
export function takeWorkflowReservation(
  scope: IssueWriteScope,
  issueUid: string,
  runId: string,
  actor: IssueActor
): boolean {
  const held = reservationOf(scope.db, issueUid, scope.now)
  if (held) {
    return held.holder === 'workflow' && held.holderRef === runId
  }
  scope.db
    .prepare(
      `INSERT INTO issue_work_reservations (issue_uid, holder, holder_ref, actor_json, created_at, expires_at)
       VALUES (?, 'workflow', ?, ?, ?, NULL)
       ON CONFLICT(issue_uid) DO UPDATE SET holder = 'workflow', holder_ref = excluded.holder_ref,
         actor_json = excluded.actor_json, created_at = excluded.created_at, expires_at = NULL`
    )
    .run(issueUid, runId, JSON.stringify(actor), scope.now)
  return true
}

/** Deletes the row a run holds; called whenever the run leaves the in-flight states. */
export function releaseWorkflowReservation(scope: IssueWriteScope, runId: string): void {
  scope.db
    .prepare("DELETE FROM issue_work_reservations WHERE holder = 'workflow' AND holder_ref = ?")
    .run(runId)
}

export function deleteExpiredReservations(scope: IssueWriteScope): number {
  const result = scope.db
    .prepare(
      "DELETE FROM issue_work_reservations WHERE issue_uid IN (SELECT uid FROM issues WHERE project_permitted(project_key)) AND holder = 'manual' AND expires_at IS NOT NULL AND expires_at <= ?"
    )
    .run(scope.now)
  return Number(result.changes)
}
