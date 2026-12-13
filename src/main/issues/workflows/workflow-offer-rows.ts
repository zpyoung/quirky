import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { IssueActor } from '../../../shared/issues/issue-types'
import type { PinnedPlan } from '../../../shared/issues/workflows/workflow-run-types'
import type { IssueWriteScope } from '../issue-store'
import { readNumber, readNumberOrNull, readText, readTextOrNull } from '../issues-row-mapping'
import { PinnedPlanSchema, parseStored } from './workflow-row-schemas'

export type OfferRow = {
  id: string
  runId: string
  stepId: string
  kind: 'start-work' | 'wait'
  workflowRev: number
  plan: PinnedPlan | null
  planHash: string | null
  status: 'open' | 'approved' | 'dismissed' | 'superseded' | 'ended'
  createdAt: number
  decidedAt: number | null
  replaces: string | null
}

function offerStatus(value: string): OfferRow['status'] {
  switch (value) {
    case 'open':
    case 'approved':
    case 'dismissed':
    case 'superseded':
    case 'ended':
      return value
    default:
      throw new Error(`Workflow store column status holds unknown value ${value}`)
  }
}

export function readOffer(db: Database.Database, offerId: string): OfferRow | null {
  const row = db.prepare('SELECT * FROM workflow_offers WHERE id = ?').get(offerId)
  return row ? offerFromRow(db, row) : null
}

export function openOffer(db: Database.Database, runId: string, stepId: string): OfferRow | null {
  const row = db
    .prepare("SELECT * FROM workflow_offers WHERE run_id = ? AND step_id = ? AND status = 'open'")
    .get(runId, stepId)
  return row ? offerFromRow(db, row) : null
}

function offerFromRow(db: Database.Database, row: SqliteRow): OfferRow {
  const runId = readText(row, 'run_id')
  const stepId = readText(row, 'step_id')
  const createdAt = readNumber(row, 'created_at')
  const id = readText(row, 'id')
  const previous = db
    .prepare(
      `SELECT id FROM workflow_offers
       WHERE run_id = ? AND step_id = ? AND status = 'superseded' AND rowid < (SELECT rowid FROM workflow_offers WHERE id = ?)
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(runId, stepId, id)
  const status = offerStatus(readText(row, 'status'))
  return {
    id,
    runId,
    stepId,
    kind: readText(row, 'kind') === 'wait' ? 'wait' : 'start-work',
    workflowRev: readNumber(row, 'workflow_rev'),
    plan: parseStored(PinnedPlanSchema, readTextOrNull(row, 'plan_json')),
    planHash: readTextOrNull(row, 'plan_hash'),
    status,
    createdAt,
    decidedAt: readNumberOrNull(row, 'decided_at'),
    replaces: previous ? readText(previous, 'id') : null
  }
}

export function insertOffer(
  scope: IssueWriteScope,
  input: {
    id: string
    runId: string
    stepId: string
    kind: 'start-work' | 'wait'
    workflowRev: number
    plan: PinnedPlan | null
  }
): void {
  scope.db
    .prepare(
      `INSERT INTO workflow_offers (id, run_id, step_id, kind, workflow_rev, plan_json, plan_hash,
         status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`
    )
    .run(
      input.id,
      input.runId,
      input.stepId,
      input.kind,
      input.workflowRev,
      input.plan ? JSON.stringify(input.plan) : null,
      input.plan?.hash ?? null,
      scope.now
    )
}

export function setOfferStatus(
  scope: IssueWriteScope,
  offerId: string,
  status: 'approved' | 'dismissed' | 'superseded' | 'ended',
  decidedBy: IssueActor | null
): void {
  scope.db
    .prepare(
      'UPDATE workflow_offers SET status = ?, decided_at = ?, decided_by_json = ? WHERE id = ?'
    )
    .run(status, scope.now, decidedBy ? JSON.stringify(decidedBy) : null, offerId)
}
