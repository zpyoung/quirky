import { randomUUID } from 'node:crypto'
import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type { IssueActivity, IssueActor } from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import {
  parseActor,
  parseJsonRecord,
  readNumber,
  readText,
  readTextOrNull
} from './issues-row-mapping'

/** The nine types the `activity` table holds; workflow events live in their own table. */
type StoredActivityType = Exclude<IssueActivity['type'], 'workflow'>

export type ActivityDraft = {
  subjectUid: string
  actor: IssueActor
  type: StoredActivityType
  body?: string
  from?: Record<string, unknown>
  to?: Record<string, unknown>
  at?: number
}

export function writeActivity(scope: IssueWriteScope, draft: ActivityDraft): string {
  const id = randomUUID()
  scope.db
    .prepare(
      `INSERT INTO activity (id, subject_uid, at, actor_json, type, body, from_json, to_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      draft.subjectUid,
      draft.at ?? scope.now,
      JSON.stringify(draft.actor),
      draft.type,
      draft.body ?? null,
      draft.from ? JSON.stringify(draft.from) : null,
      draft.to ? JSON.stringify(draft.to) : null
    )
  return id
}

const ACTIVITY_TYPES: readonly StoredActivityType[] = [
  'created',
  'converted',
  'comment',
  'status',
  'edit',
  'relation',
  'link',
  'claim',
  'undo'
]

function activityType(value: string): StoredActivityType {
  const match = ACTIVITY_TYPES.find((type) => type === value)
  if (!match) {
    throw new Error(`Unknown issue activity type ${value}`)
  }
  return match
}

export function activityFromRow(row: SqliteRow, subjectId: string): IssueActivity {
  const body = readTextOrNull(row, 'body')
  const from = parseJsonRecord(readTextOrNull(row, 'from_json'))
  const to = parseJsonRecord(readTextOrNull(row, 'to_json'))
  return {
    id: readText(row, 'id'),
    subjectUid: readText(row, 'subject_uid'),
    subjectId,
    at: readNumber(row, 'at'),
    actor: parseActor(readText(row, 'actor_json')),
    type: activityType(readText(row, 'type')),
    ...(body === null ? {} : { body }),
    ...(from ? { from } : {}),
    ...(to ? { to } : {})
  }
}

function workflowActivityFromRow(row: SqliteRow, subjectId: string): IssueActivity {
  return {
    id: `wfe_${readNumber(row, 'id')}`,
    subjectUid: readText(row, 'issue_uid'),
    subjectId,
    at: readNumber(row, 'at'),
    actor: parseActor(readText(row, 'actor_json')),
    type: 'workflow',
    body: readText(row, 'summary')
  }
}

/**
 * Activity for one subject, oldest first. Workflow events about the subject are merged in by
 * time as `workflow` entries; they are never written to the `activity` table.
 */
export function readActivity(
  db: Database.Database,
  subjectUid: string,
  subjectId: string
): IssueActivity[] {
  const stored = db
    .prepare(
      `SELECT id, subject_uid, at, actor_json, type, body, from_json, to_json
       FROM activity WHERE subject_uid = ? ORDER BY rowid`
    )
    .all(subjectUid)
    .map((row) => activityFromRow(row, subjectId))
  const events = db
    .prepare(
      `SELECT id, issue_uid, at, actor_json, summary
       FROM workflow_events WHERE issue_uid = ? ORDER BY id`
    )
    .all(subjectUid)
    .map((row) => workflowActivityFromRow(row, subjectId))
  if (events.length === 0) {
    return stored
  }
  return [...stored, ...events].sort((a, b) => a.at - b.at)
}
