import { z } from 'zod'
import {
  PendingLoopDecisionSchema,
  SettledLoopDecisionSchema,
  type PendingLoopDecision,
  type SettledLoopDecision
} from '../../shared/fork-loops/loop-owner-decision'
import type Database from '../sqlite/sync-database'
import { parseJson } from './loop-database'

type DecisionState = 'pending' | SettledLoopDecision['state']

export type StoredLoopDecision = {
  request: PendingLoopDecision
  state: DecisionState
  settledAt: number | null
}

const RowSchema = z.object({
  state: z.enum(['pending', ...SettledLoopDecisionSchema.shape.state.options]),
  request_json: z.string(),
  settled_at: z.number().nullable()
})

function toDecision(raw: unknown): StoredLoopDecision {
  const row = RowSchema.parse(raw)
  return {
    request: parseJson(PendingLoopDecisionSchema, row.request_json),
    state: row.state,
    settledAt: row.settled_at
  }
}

export function insertDecision(
  db: Database.Database,
  loopId: string,
  request: PendingLoopDecision
): void {
  db.prepare(
    `INSERT INTO loop_owner_decisions (loop_id, id, state, request_json, created_at)
     VALUES (?, ?, 'pending', ?, ?)`
  ).run(loopId, request.id, JSON.stringify(request), request.proposedAt)
}

export function readDecision(
  db: Database.Database,
  loopId: string,
  id: string
): StoredLoopDecision | null {
  const row = db
    .prepare('SELECT * FROM loop_owner_decisions WHERE loop_id = ? AND id = ?')
    .get(loopId, id)
  return row === undefined ? null : toDecision(row)
}

/** The proposal still waiting for an answer or being applied; a loop has at most one. */
export function readOpenDecision(db: Database.Database, loopId: string): StoredLoopDecision | null {
  const row = db
    .prepare(
      `SELECT * FROM loop_owner_decisions
       WHERE loop_id = ? AND state IN ('pending', 'approved')`
    )
    .get(loopId)
  return row === undefined ? null : toDecision(row)
}

export function readLastAnsweredDecision(
  db: Database.Database,
  loopId: string
): StoredLoopDecision | null {
  const row = db
    .prepare(
      `SELECT * FROM loop_owner_decisions WHERE loop_id = ? AND state <> 'pending'
       ORDER BY settled_at DESC, rowid DESC LIMIT 1`
    )
    .get(loopId)
  return row === undefined ? null : toDecision(row)
}

/** Moves one decision on, and does nothing when it is no longer in `from`. */
export function moveDecision(
  db: Database.Database,
  target: { loopId: string; id: string; from: DecisionState },
  next: { state: SettledLoopDecision['state']; at: number; answeredBy?: string }
): void {
  db.prepare(
    `UPDATE loop_owner_decisions
     SET state = ?, settled_at = ?, answered_by = COALESCE(?, answered_by)
     WHERE loop_id = ? AND id = ? AND state = ?`
  ).run(next.state, next.at, next.answeredBy ?? null, target.loopId, target.id, target.from)
}

export function hasInterruptedDecisions(db: Database.Database): boolean {
  return (
    db.prepare("SELECT 1 FROM loop_owner_decisions WHERE state = 'approved' LIMIT 1").get() !==
    undefined
  )
}

export function markInterruptedDecisionsUnknown(db: Database.Database, at: number): void {
  db.prepare(
    "UPDATE loop_owner_decisions SET state = 'unknown', settled_at = ? WHERE state = 'approved'"
  ).run(at)
}
