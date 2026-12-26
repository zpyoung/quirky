import { z } from 'zod'
import {
  LoopCheckpointReferenceSchema,
  LoopRestoreRecordSchema
} from '../../shared/fork-loops/loop-checkpoint'
import {
  PendingLoopDecisionSchema,
  SettledLoopDecisionSchema,
  type PendingLoopDecision,
  type SettledLoopDecision
} from '../../shared/fork-loops/loop-owner-decision'
import type Database from '../sqlite/sync-database'
import { nullableJson, parseJson } from './loop-json-columns'

type DecisionState = 'pending' | SettledLoopDecision['state']

/** What an approved restore does: the files the preview offered, and proof of which preview. */
export const LoopRestoreOrderSchema = z
  .object({
    reference: LoopCheckpointReferenceSchema,
    token: z.string(),
    paths: z.array(z.string()).min(1)
  })
  .strict()
export type LoopRestoreOrder = z.infer<typeof LoopRestoreOrderSchema>

export type StoredLoopDecision = {
  request: PendingLoopDecision
  state: DecisionState
  settledAt: number | null
  restore: LoopRestoreOrder | null
}

const RowSchema = z.object({
  state: z.enum(['pending', ...SettledLoopDecisionSchema.shape.state.options]),
  loop_id: z.string(),
  id: z.string(),
  request_json: z.string(),
  settled_at: z.number().nullable(),
  restore_json: z.string().nullable(),
  /** The loop's last restore when this was approved. Nothing else may restore until it ends. */
  restores_before: z.number().nullable()
})
type DecisionRow = z.infer<typeof RowSchema>

/** What became of an approval whose end nobody saw, from the restore filed under it. */
export const RESTORE_OUTCOME = {
  applied: 'applied',
  conflict: 'failed',
  'rolled-back': 'failed',
  applying: 'unknown'
} as const

/** What the restore filed under an approval says came of it; null when it filed none. */
function filedOutcome(
  db: Database.Database,
  { loop_id: loopId, restores_before: before }: DecisionRow
): (typeof RESTORE_OUTCOME)[keyof typeof RESTORE_OUTCOME] | null {
  const row =
    before === null
      ? undefined
      : db
          .prepare('SELECT state FROM restores WHERE loop_id = ? AND seq = ?')
          .get(loopId, before + 1)
  return row === undefined
    ? null
    : RESTORE_OUTCOME[LoopRestoreRecordSchema.pick({ state: true }).parse(row).state]
}

function toDecision(db: Database.Database, raw: unknown): StoredLoopDecision {
  const row = RowSchema.parse(raw)
  return {
    request: parseJson(PendingLoopDecisionSchema, row.request_json),
    // an interrupted restore is put back after the decision was filed as unknown
    state: row.state === 'unknown' ? (filedOutcome(db, row) ?? row.state) : row.state,
    settledAt: row.settled_at,
    restore: row.restore_json === null ? null : parseJson(LoopRestoreOrderSchema, row.restore_json)
  }
}

export function insertDecision(
  db: Database.Database,
  loopId: string,
  request: PendingLoopDecision,
  restore: LoopRestoreOrder | null
): void {
  db.prepare(
    `INSERT INTO loop_owner_decisions
       (loop_id, id, state, request_json, created_at, restore_json)
     VALUES (?, ?, 'pending', ?, ?, ?)`
  ).run(loopId, request.id, JSON.stringify(request), request.proposedAt, nullableJson(restore))
}

export function readDecision(
  db: Database.Database,
  loopId: string,
  id: string
): StoredLoopDecision | null {
  const row = db
    .prepare('SELECT * FROM loop_owner_decisions WHERE loop_id = ? AND id = ?')
    .get(loopId, id)
  return row === undefined ? null : toDecision(db, row)
}

/** The proposal still waiting for an answer or being applied; a loop has at most one. */
export function readOpenDecision(db: Database.Database, loopId: string): StoredLoopDecision | null {
  const row = db
    .prepare(
      `SELECT * FROM loop_owner_decisions
       WHERE loop_id = ? AND state IN ('pending', 'approved')`
    )
    .get(loopId)
  return row === undefined ? null : toDecision(db, row)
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
  return row === undefined ? null : toDecision(db, row)
}

/** Newest first. */
export function readSettledDecisions(
  db: Database.Database,
  loopId: string,
  states: readonly SettledLoopDecision['state'][]
): StoredLoopDecision[] {
  return db
    .prepare(
      `SELECT * FROM loop_owner_decisions
       WHERE loop_id = ? AND state IN (SELECT value FROM json_each(?))
       ORDER BY settled_at DESC, rowid DESC`
    )
    .all(loopId, JSON.stringify(states))
    .map((row) => toDecision(db, row))
}

/** Withdraws a proposal nobody has answered yet. */
export function supersedePendingDecision(db: Database.Database, loopId: string, at: number): void {
  db.prepare(
    `UPDATE loop_owner_decisions SET state = 'superseded', settled_at = ?
     WHERE loop_id = ? AND state = 'pending'`
  ).run(at, loopId)
}

/** Withdraws the last answer when it was a yes to a fresh session that no iteration has run in yet. */
export function supersedeUnusedReset(db: Database.Database, loopId: string, at: number): void {
  const last = readLastAnsweredDecision(db, loopId)
  if (last?.request.kind !== 'reset' || (last.state !== 'applied' && last.state !== 'unknown')) {
    return
  }
  const isUsed = db
    .prepare('SELECT 1 FROM iterations WHERE loop_id = ? AND started_at > ? LIMIT 1')
    .get(loopId, last.settledAt)
  if (isUsed === undefined) {
    const target = { loopId, id: last.request.id, from: last.state }
    moveDecision(db, target, { state: 'superseded', at })
  }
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

/** Approves a pending decision, and notes which restore of the loop will be its own. */
export function approveDecision(
  db: Database.Database,
  { loopId, id }: { loopId: string; id: string },
  { at, answeredBy }: { at: number; answeredBy: string }
): void {
  db.prepare(
    `UPDATE loop_owner_decisions
     SET state = 'approved', settled_at = ?, answered_by = ?,
       restores_before = (SELECT COALESCE(MAX(seq), 0) FROM restores WHERE loop_id = ?)
     WHERE loop_id = ? AND id = ? AND state = 'pending'`
  ).run(at, answeredBy, loopId, loopId, id)
}

export function hasInterruptedDecisions(db: Database.Database): boolean {
  return (
    db.prepare("SELECT 1 FROM loop_owner_decisions WHERE state = 'approved' LIMIT 1").get() !==
    undefined
  )
}

/**
 * Ends approved changes nobody saw the end of. A restore files what it will write before it writes,
 * so one that filed nothing changed nothing. */
export function settleInterruptedDecisions(
  db: Database.Database,
  at: number,
  only?: { loopId: string; id: string }
): void {
  const rows = db.prepare("SELECT * FROM loop_owner_decisions WHERE state = 'approved'").all()
  for (const raw of rows) {
    const row = RowSchema.parse(raw)
    if (only && (row.loop_id !== only.loopId || row.id !== only.id)) {
      continue
    }
    const state = row.restore_json === null ? 'unknown' : (filedOutcome(db, row) ?? 'failed')
    moveDecision(db, { loopId: row.loop_id, id: row.id, from: 'approved' }, { state, at })
  }
}
