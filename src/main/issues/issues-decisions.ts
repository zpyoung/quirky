import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { IssuesError } from '../../shared/issues/issues-error'
import { formatDecisionId, formatIssueId } from '../../shared/issues/issue-ids'
import type {
  DecisionCreateInput,
  DecisionUpdateInput
} from '../../shared/rpc-contract/issues-params'
import {
  DECISION_STATUSES,
  type DecisionRecord,
  type DecisionStatus,
  type IssueActor
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import { findSubjectUid } from './issues-lookup'
import { takeDecisionNumber } from './issues-projects'
import {
  parseActor,
  parseStringArray,
  prefixesByProjectKey,
  readNumber,
  readText,
  readTextOrNull
} from './issues-row-mapping'

export const DECISION_COLUMNS = `uid, project_key, number, title, status, superseded_by_uid, context, decision,
  consequences, related_issue_uids_json, filed_by_json, revision, created_at, updated_at`

const DecisionStatusSchema = z.enum(DECISION_STATUSES)

export function hydrateDecisions(db: Database.Database, rows: SqliteRow[]): DecisionRecord[] {
  if (rows.length === 0) {
    return []
  }
  const prefixes = prefixesByProjectKey(db)
  const uidList = JSON.stringify(rows.map((row) => readText(row, 'uid')))
  const aliases = new Map<string, string[]>()
  for (const row of db
    .prepare(
      'SELECT subject_uid, alias FROM aliases WHERE subject_uid IN (SELECT value FROM json_each(?)) ORDER BY rowid'
    )
    .all(uidList)) {
    const uid = readText(row, 'subject_uid')
    aliases.set(uid, [...(aliases.get(uid) ?? []), readText(row, 'alias')])
  }
  const issueNumbers = new Map<string, number>()
  for (const row of db.prepare('SELECT uid, number FROM issues').all()) {
    issueNumbers.set(readText(row, 'uid'), readNumber(row, 'number'))
  }
  const decisionNumbers = new Map<string, number>()
  for (const row of db.prepare('SELECT uid, number FROM decisions').all()) {
    decisionNumbers.set(readText(row, 'uid'), readNumber(row, 'number'))
  }
  return rows.map((row) => {
    const projectKey = readText(row, 'project_key')
    const prefix = prefixes.get(projectKey) ?? ''
    const id = formatDecisionId(prefix, readNumber(row, 'number'))
    const supersededUid = readTextOrNull(row, 'superseded_by_uid')
    const supersededNumber = supersededUid ? decisionNumbers.get(supersededUid) : undefined
    const relatedIssueIds = parseStringArray(readText(row, 'related_issue_uids_json')).flatMap(
      (uid) => {
        const number = issueNumbers.get(uid)
        return number === undefined ? [] : [formatIssueId(prefix, number)]
      }
    )
    return {
      uid: readText(row, 'uid'),
      id,
      projectKey,
      number: readNumber(row, 'number'),
      title: readText(row, 'title'),
      status: DecisionStatusSchema.parse(readText(row, 'status')),
      supersededBy:
        supersededNumber === undefined ? null : formatDecisionId(prefix, supersededNumber),
      context: readText(row, 'context'),
      decision: readText(row, 'decision'),
      consequences: readText(row, 'consequences'),
      relatedIssueIds,
      filedBy: parseActor(readText(row, 'filed_by_json')),
      aliases: (aliases.get(readText(row, 'uid')) ?? []).filter(
        (alias) => alias.toLowerCase() !== id.toLowerCase()
      ),
      revision: readNumber(row, 'revision'),
      createdAt: readNumber(row, 'created_at'),
      updatedAt: readNumber(row, 'updated_at')
    }
  })
}

export function loadDecision(db: Database.Database, uid: string): DecisionRecord | undefined {
  const rows = db.prepare(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE uid = ?`).all(uid)
  return hydrateDecisions(db, rows)[0]
}

export function requireDecision(db: Database.Database, uid: string): DecisionRecord {
  const decision = loadDecision(db, uid)
  if (!decision) {
    throw new Error(`Decision ${uid} vanished inside its transaction`)
  }
  return decision
}

export function loadDecisionsForProjects(
  db: Database.Database,
  projectKeys: string[]
): DecisionRecord[] {
  const rows = db
    .prepare(
      `SELECT ${DECISION_COLUMNS} FROM decisions
       WHERE project_key IN (SELECT value FROM json_each(?)) ORDER BY project_key, number`
    )
    .all(JSON.stringify(projectKeys))
  return hydrateDecisions(db, rows)
}

function resolveSupersededBy(
  db: Database.Database,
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
  db: Database.Database,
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
  const values: Database.BindValue[] = []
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

function supersededUidOf(db: Database.Database, decision: DecisionRecord): string | null {
  const row = db.prepare('SELECT superseded_by_uid FROM decisions WHERE uid = ?').get(decision.uid)
  return row ? readTextOrNull(row, 'superseded_by_uid') : null
}

function relatedUidsOf(db: Database.Database, uid: string): string[] {
  const row = db.prepare('SELECT related_issue_uids_json FROM decisions WHERE uid = ?').get(uid)
  return row ? parseStringArray(readText(row, 'related_issue_uids_json')) : []
}
