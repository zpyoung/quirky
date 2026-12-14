import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import type { SqliteRow } from './issue-store'
import { IssueLinkedWorkSchema, IssueSessionRefSchema } from './issues-params'
import { formatIssueId } from './issue-ids'
import {
  ISSUE_CANCEL_REASONS,
  ISSUE_KINDS,
  ISSUE_LABEL_COLORS,
  ISSUE_PRIORITIES,
  ISSUE_RELATION_KINDS,
  ISSUE_STATUSES,
  type IssueActor,
  type IssueLabel,
  type IssueLinkedWork,
  type IssueLocation,
  type IssueRecord,
  type IssueRelation
} from './issue-types'

export const ISSUE_COLUMNS = `uid, project_key, number, kind, title, description, status, cancel_reason,
  priority, location_json, filed_by_json, worked_by_json, revision, created_at, updated_at,
  last_touched_at`

const IssueActorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human') }),
  z.object({
    kind: z.literal('agent'),
    tool: z.string(),
    model: z.string().nullable(),
    session: IssueSessionRefSchema,
    worktreeId: z.string().optional(),
    branch: z.string().optional(),
    commit: z.string().optional()
  }),
  z.object({
    kind: z.literal('unknown-agent'),
    worktreeId: z.string().optional(),
    branch: z.string().optional(),
    commit: z.string().optional()
  })
])
const IssueLocationSchema = z.object({ path: z.string(), line: z.number().int().optional() })

export function readText(row: SqliteRow, column: string): string {
  const value = row[column]
  if (typeof value !== 'string') {
    throw new Error(`Issues store column ${column} is not text`)
  }
  return value
}

export function readTextOrNull(row: SqliteRow, column: string): string | null {
  const value = row[column]
  return typeof value === 'string' ? value : null
}

export function readNumber(row: SqliteRow, column: string): number {
  const value = row[column]
  if (typeof value !== 'number' && typeof value !== 'bigint') {
    throw new Error(`Issues store column ${column} is not an integer`)
  }
  return Number(value)
}

export function readNumberOrNull(row: SqliteRow, column: string): number | null {
  const value = row[column]
  return typeof value === 'number' || typeof value === 'bigint' ? Number(value) : null
}

export function parseActor(json: string): IssueActor {
  return IssueActorSchema.parse(JSON.parse(json))
}

export function parseLocation(json: string | null): IssueLocation | null {
  return json === null ? null : IssueLocationSchema.parse(JSON.parse(json))
}

export function parseLinkedWork(json: string): IssueLinkedWork {
  return IssueLinkedWorkSchema.parse(JSON.parse(json))
}

export function parseJsonRecord(json: string | null): Record<string, unknown> | undefined {
  if (json === null) {
    return undefined
  }
  return z.record(z.string(), z.unknown()).parse(JSON.parse(json))
}

export function parseStringArray(json: string): string[] {
  return z.array(z.string()).parse(JSON.parse(json))
}

const IssueKindSchema = z.enum(ISSUE_KINDS)
const IssueStatusSchema = z.enum(ISSUE_STATUSES)
const IssuePrioritySchema = z.enum(ISSUE_PRIORITIES)
const IssueCancelReasonSchema = z.enum(ISSUE_CANCEL_REASONS)
const IssueRelationKindSchema = z.enum(ISSUE_RELATION_KINDS)
const IssueLabelColorSchema = z.enum(ISSUE_LABEL_COLORS)

function prefixesByProjectKey(db: DatabaseSync, rows: SqliteRow[]): Map<string, string> {
  const keys = new Set(rows.map((row) => readText(row, 'project_key')))
  const prefixes = new Map<string, string>()
  for (const row of db
    .prepare(
      'SELECT project_key, prefix FROM projects WHERE project_key IN (SELECT value FROM json_each(?))'
    )
    .all(JSON.stringify([...keys]))) {
    prefixes.set(readText(row, 'project_key'), readText(row, 'prefix'))
  }
  return prefixes
}

export function loadIssueRows(db: DatabaseSync, uids: string[]): SqliteRow[] {
  return db
    .prepare(
      `SELECT ${ISSUE_COLUMNS} FROM issues WHERE uid IN (SELECT value FROM json_each(?)) ORDER BY project_key, number`
    )
    .all(JSON.stringify(uids))
}

/** Builds full records (labels, relations, links, aliases) for the given issue rows. */
export function hydrateIssues(db: DatabaseSync, rows: SqliteRow[]): IssueRecord[] {
  if (rows.length === 0) {
    return []
  }
  const uidList = JSON.stringify(rows.map((row) => readText(row, 'uid')))
  const prefixes = prefixesByProjectKey(db, rows)

  const labels = new Map<string, IssueLabel[]>()
  for (const row of db
    .prepare(
      `SELECT il.issue_uid AS issue_uid, l.name AS name, l.color AS color
       FROM issue_labels il
       JOIN issues i ON i.uid = il.issue_uid
       JOIN labels l ON l.project_key = i.project_key AND l.name_lower = il.name_lower
       WHERE il.issue_uid IN (SELECT value FROM json_each(?))
       ORDER BY il.rowid`
    )
    .all(uidList)) {
    pushTo(labels, readText(row, 'issue_uid'), {
      name: readText(row, 'name'),
      color: IssueLabelColorSchema.parse(readText(row, 'color'))
    })
  }

  const relations = new Map<string, IssueRelation[]>()
  for (const row of db
    .prepare(
      `SELECT r.from_uid AS from_uid, r.kind AS kind, r.to_uid AS to_uid,
         f.number AS from_number, t.number AS to_number, f.project_key AS project_key
       FROM relations r
       JOIN issues f ON f.uid = r.from_uid
       JOIN issues t ON t.uid = r.to_uid AND t.project_key = f.project_key
       WHERE r.from_uid IN (SELECT value FROM json_each(?))
          OR r.to_uid IN (SELECT value FROM json_each(?))
       ORDER BY r.rowid`
    )
    .all(uidList, uidList)) {
    const prefix = prefixes.get(readText(row, 'project_key')) ?? ''
    const kind = IssueRelationKindSchema.parse(readText(row, 'kind'))
    const fromUid = readText(row, 'from_uid')
    const toUid = readText(row, 'to_uid')
    pushTo(relations, fromUid, {
      kind,
      otherId: formatIssueId(prefix, readNumber(row, 'to_number')),
      direction: 'out'
    })
    pushTo(relations, toUid, {
      kind,
      otherId: formatIssueId(prefix, readNumber(row, 'from_number')),
      direction: 'in'
    })
  }

  const links = new Map<string, IssueLinkedWork[]>()
  for (const row of db
    .prepare(
      'SELECT issue_uid, work_json FROM links WHERE issue_uid IN (SELECT value FROM json_each(?)) ORDER BY rowid'
    )
    .all(uidList)) {
    pushTo(links, readText(row, 'issue_uid'), parseLinkedWork(readText(row, 'work_json')))
  }

  const aliases = new Map<string, string[]>()
  for (const row of db
    .prepare(
      `SELECT a.subject_uid, a.alias FROM aliases a JOIN issues i
       ON i.uid = a.subject_uid AND i.project_key = a.project_key
       WHERE a.subject_uid IN (SELECT value FROM json_each(?)) ORDER BY a.rowid`
    )
    .all(uidList)) {
    pushTo(aliases, readText(row, 'subject_uid'), readText(row, 'alias'))
  }

  return rows.map((row) => {
    const uid = readText(row, 'uid')
    const projectKey = readText(row, 'project_key')
    const number = readNumber(row, 'number')
    const id = formatIssueId(prefixes.get(projectKey) ?? '', number)
    const workedBy = readTextOrNull(row, 'worked_by_json')
    const cancelReason = readTextOrNull(row, 'cancel_reason')
    return {
      uid,
      id,
      projectKey,
      number,
      kind: IssueKindSchema.parse(readText(row, 'kind')),
      title: readText(row, 'title'),
      description: readText(row, 'description'),
      status: IssueStatusSchema.parse(readText(row, 'status')),
      cancelReason: cancelReason === null ? null : IssueCancelReasonSchema.parse(cancelReason),
      priority: IssuePrioritySchema.parse(readText(row, 'priority')),
      labels: labels.get(uid) ?? [],
      location: parseLocation(readTextOrNull(row, 'location_json')),
      relations: relations.get(uid) ?? [],
      linkedWork: links.get(uid) ?? [],
      filedBy: parseActor(readText(row, 'filed_by_json')),
      workedBy: workedBy === null ? null : parseActor(workedBy),
      aliases: (aliases.get(uid) ?? []).filter((alias) => alias.toLowerCase() !== id.toLowerCase()),
      revision: readNumber(row, 'revision'),
      createdAt: readNumber(row, 'created_at'),
      updatedAt: readNumber(row, 'updated_at'),
      lastTouchedAt: readNumber(row, 'last_touched_at')
    }
  })
}

export function loadIssue(db: DatabaseSync, uid: string): IssueRecord | undefined {
  return hydrateIssues(db, loadIssueRows(db, [uid]))[0]
}

export function requireIssue(db: DatabaseSync, uid: string): IssueRecord {
  const issue = loadIssue(db, uid)
  if (!issue) {
    throw new Error(`Issue ${uid} vanished inside its transaction`)
  }
  return issue
}

export function loadIssuesForProjects(
  db: DatabaseSync,
  projectKeys: string[],
  statuses?: string[]
): IssueRecord[] {
  const rows = db
    .prepare(
      `SELECT ${ISSUE_COLUMNS} FROM issues
       WHERE project_key IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR status IN (SELECT value FROM json_each(?)))
       ORDER BY project_key, number`
    )
    .all(
      JSON.stringify(projectKeys),
      statuses ? JSON.stringify(statuses) : null,
      statuses ? JSON.stringify(statuses) : null
    )
  return hydrateIssues(db, rows)
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key)
  if (list) {
    list.push(value)
  } else {
    map.set(key, [value])
  }
}
