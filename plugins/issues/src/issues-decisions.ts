import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { SqliteRow } from './issue-store'
import { IssuesError } from './issues-error'
import { formatDecisionId, formatIssueId } from './issue-ids'
import type { DecisionCreateInput, DecisionListInput, DecisionUpdateInput } from './issues-params'
import {
  DECISION_STATUSES,
  type DecisionRecord,
  type DecisionStatus,
  type IssueActor
} from './issue-types'
import type { IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import { findSubjectUid } from './issues-lookup'
import { takeDecisionNumber } from './issues-projects'
import {
  parseActor,
  parseStringArray,
  readNumber,
  readText,
  readTextOrNull
} from './issues-row-mapping'

const DecisionStatusSchema = z.enum(DECISION_STATUSES)
const summaryColumns = `d.uid, d.project_key, d.number, d.title, d.status, d.revision,
  p.prefix, successor.number AS successor_number`
const sources = `FROM decisions d JOIN projects p ON p.project_key = d.project_key
  LEFT JOIN decisions successor ON successor.uid = d.superseded_by_uid
    AND successor.project_key = d.project_key`

function summary(row: SqliteRow) {
  const prefix = readText(row, 'prefix')
  const number = readNumber(row, 'number')
  return {
    uid: readText(row, 'uid'),
    projectKey: readText(row, 'project_key'),
    number,
    id: formatDecisionId(prefix, number),
    title: readText(row, 'title'),
    status: DecisionStatusSchema.parse(readText(row, 'status')),
    supersededBy:
      row.successor_number === null
        ? null
        : formatDecisionId(prefix, readNumber(row, 'successor_number')),
    revision: readNumber(row, 'revision')
  }
}

export function requireDecision(db: DatabaseSync, uid: string): DecisionRecord {
  const row = db
    .prepare(
      `SELECT ${summaryColumns}, d.context, d.decision, d.consequences, d.related_issue_uids_json,
       d.filed_by_json, d.created_at, d.updated_at ${sources} WHERE d.uid = ?`
    )
    .get(uid)
  if (!row) {
    throw new Error(`Decision ${uid} vanished inside its transaction`)
  }
  const item = summary(row)
  const prefix = readText(row, 'prefix')
  const relatedIssueIds = db
    .prepare(
      `SELECT i.number FROM json_each(?) ref CROSS JOIN issues i ON i.uid = ref.value
     WHERE i.project_key = ? ORDER BY ref.key`
    )
    .all(readText(row, 'related_issue_uids_json'), item.projectKey)
    .map((issue) => formatIssueId(prefix, readNumber(issue, 'number')))
  const aliases = db
    .prepare(
      'SELECT alias FROM aliases WHERE project_key = ? AND subject_uid = ? AND alias <> ? COLLATE NOCASE ORDER BY rowid'
    )
    .all(item.projectKey, uid, item.id)
    .map((alias) => readText(alias, 'alias'))
  return {
    ...item,
    context: readText(row, 'context'),
    decision: readText(row, 'decision'),
    consequences: readText(row, 'consequences'),
    relatedIssueIds,
    filedBy: parseActor(readText(row, 'filed_by_json')),
    aliases,
    createdAt: readNumber(row, 'created_at'),
    updatedAt: readNumber(row, 'updated_at')
  }
}

export function loadDecisionsForProjects(
  db: DatabaseSync,
  projectKeys: string[],
  { limit = 40, cursor }: DecisionListInput
) {
  const rows = db
    .prepare(
      `SELECT ${summaryColumns} ${sources}
     WHERE d.project_key IN (SELECT value FROM json_each(?))
       ${cursor ? 'AND (d.number, d.project_key) < (?, ?)' : ''}
     ORDER BY d.number DESC, d.project_key DESC LIMIT ?`
    )
    .all(JSON.stringify(projectKeys), ...(cursor ? [cursor.number, cursor.key] : []), limit + 1)
  const items = rows.slice(0, limit).map(summary)
  const last = items.at(-1)
  return {
    items,
    cursor: last && rows.length > limit ? { number: last.number, key: last.projectKey } : null
  }
}

function resolveSupersededBy(
  db: DatabaseSync,
  projectKey: string,
  reference: string,
  ownUid: string | null
): string {
  let uid: string
  try {
    uid = findSubjectUid(db, reference, [projectKey], 'decision')
  } catch (error) {
    if (error instanceof IssuesError && error.code === 'not_found') {
      throw new IssuesError(
        'invalid_argument',
        'supersededBy must name a decision in the same project'
      )
    }
    throw error
  }
  const row = db.prepare('SELECT project_key FROM decisions WHERE uid = ?').get(uid)
  if (!row || readText(row, 'project_key') !== projectKey || uid === ownUid) {
    throw new IssuesError(
      'invalid_argument',
      'supersededBy must name another decision in the same project'
    )
  }
  return uid
}

function resolveRelatedIssues(
  db: DatabaseSync,
  projectKey: string,
  references: string[]
): string[] {
  const uids: string[] = []
  for (const reference of references) {
    const uid = findSubjectUid(db, reference, [projectKey], 'issue')
    const row = db.prepare('SELECT project_key FROM issues WHERE uid = ?').get(uid)
    if (!row || readText(row, 'project_key') !== projectKey) {
      throw new IssuesError('invalid_argument', 'Related issues must belong to the same project')
    }
    if (!uids.includes(uid)) {
      uids.push(uid)
    }
  }
  return uids
}

function assertSupersedeConsistent(status: DecisionStatus, supersededByUid: string | null): void {
  if (status === 'superseded' && supersededByUid === null) {
    throw new IssuesError('invalid_argument', 'A superseded decision requires supersededBy')
  }
  if (status !== 'superseded' && supersededByUid !== null) {
    throw new IssuesError('invalid_argument', 'supersededBy requires the superseded status')
  }
}

export function insertDecision(
  scope: IssueWriteScope,
  projectKey: string,
  input: DecisionCreateInput,
  actor: IssueActor
): string {
  const status = input.status ?? 'proposed'
  const supersededByUid = input.supersededBy
    ? resolveSupersededBy(scope.db, projectKey, input.supersededBy, null)
    : null
  assertSupersedeConsistent(status, supersededByUid)
  const related = resolveRelatedIssues(scope.db, projectKey, input.relatedIssueIds ?? [])
  const uid = randomUUID()
  scope.db
    .prepare(
      `INSERT INTO decisions (uid, project_key, number, title, status, superseded_by_uid, context,
         decision, consequences, related_issue_uids_json, filed_by_json, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      uid,
      projectKey,
      takeDecisionNumber(scope, projectKey),
      input.title,
      status,
      supersededByUid,
      input.context ?? '',
      input.decision ?? '',
      input.consequences ?? '',
      JSON.stringify(related),
      JSON.stringify(actor),
      scope.now,
      scope.now
    )
  writeActivity(scope, {
    subjectUid: uid,
    actor,
    type: 'created',
    to: { title: input.title, status }
  })
  scope.touch(projectKey)
  return uid
}

/** Applies an edit, returning false when nothing changed. A stale `ifRevision` throws conflict. */
export function patchDecision(
  scope: IssueWriteScope,
  before: DecisionRecord,
  input: DecisionUpdateInput,
  actor: IssueActor
): boolean {
  if (input.ifRevision !== undefined && input.ifRevision !== before.revision) {
    throw new IssuesError('conflict', 'Decision was changed by someone else', { current: before })
  }
  const status = input.status ?? before.status
  const supersededByUid =
    status !== 'superseded'
      ? null
      : input.supersededBy === undefined
        ? supersededUidOf(scope.db, before)
        : input.supersededBy === null
          ? null
          : resolveSupersededBy(scope.db, before.projectKey, input.supersededBy, before.uid)
  if (status !== 'superseded' && input.supersededBy) {
    throw new IssuesError('invalid_argument', 'supersededBy requires the superseded status')
  }
  assertSupersedeConsistent(status, supersededByUid)

  const from: Record<string, unknown> = {}
  const to: Record<string, unknown> = {}
  const sets: string[] = []
  const values: SQLInputValue[] = []
  const field = (name: string, column: string, previous: string, next: string | undefined) => {
    if (next !== undefined && next !== previous) {
      from[name] = previous
      to[name] = next
      sets.push(`${column} = ?`)
      values.push(next)
    }
  }
  field('title', 'title', before.title, input.title)
  field('context', 'context', before.context, input.context)
  field('decision', 'decision', before.decision, input.decision)
  field('consequences', 'consequences', before.consequences, input.consequences)
  if (input.relatedIssueIds) {
    const related = resolveRelatedIssues(scope.db, before.projectKey, input.relatedIssueIds)
    const current = relatedUidsOf(scope.db, before.uid)
    if (JSON.stringify(related) !== JSON.stringify(current)) {
      from.relatedIssueIds = before.relatedIssueIds
      to.relatedIssueIds = input.relatedIssueIds
      sets.push('related_issue_uids_json = ?')
      values.push(JSON.stringify(related))
    }
  }
  const statusChanged =
    status !== before.status || supersededByUid !== supersededUidOf(scope.db, before)
  if (sets.length === 0 && !statusChanged) {
    return false
  }
  if (statusChanged) {
    sets.push('status = ?', 'superseded_by_uid = ?')
    values.push(status, supersededByUid)
  }
  sets.push('revision = revision + 1', 'updated_at = ?')
  values.push(scope.now)
  scope.db
    .prepare(`UPDATE decisions SET ${sets.join(', ')} WHERE uid = ?`)
    .run(...values, before.uid)
  if (statusChanged) {
    const after = requireDecision(scope.db, before.uid)
    writeActivity(scope, {
      subjectUid: before.uid,
      actor,
      type: 'status',
      from: { status: before.status, supersededBy: before.supersededBy },
      to: { status: after.status, supersededBy: after.supersededBy }
    })
  }
  if (Object.keys(to).length > 0) {
    writeActivity(scope, { subjectUid: before.uid, actor, type: 'edit', from, to })
  }
  scope.touch(before.projectKey)
  return true
}

function supersededUidOf(db: DatabaseSync, decision: DecisionRecord): string | null {
  const row = db.prepare('SELECT superseded_by_uid FROM decisions WHERE uid = ?').get(decision.uid)
  return row ? readTextOrNull(row, 'superseded_by_uid') : null
}

function relatedUidsOf(db: DatabaseSync, uid: string): string[] {
  const row = db.prepare('SELECT related_issue_uids_json FROM decisions WHERE uid = ?').get(uid)
  return row ? parseStringArray(readText(row, 'related_issue_uids_json')) : []
}
