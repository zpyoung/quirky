import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { IssuesError } from '../../shared/issues/issues-error'
import { IssueListQuerySchema } from '../../shared/rpc-contract/issues-params'
import {
  ISSUE_LABEL_COLORS,
  issueLabelColorForName,
  type IssueLabel,
  type IssueLabelColor,
  type IssueSavedView,
  type IssueSavedViewFilter
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import { readNumber, readText } from './issues-row-mapping'

const IssueLabelColorSchema = z.enum(ISSUE_LABEL_COLORS)
const SavedViewFilterSchema = IssueListQuerySchema.omit({ target: true, limit: true })

function normalizeLabelName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) {
    throw new IssuesError('invalid_argument', 'Label names cannot be empty')
  }
  return trimmed
}

/** Adds unknown names to the project's catalog and returns the lowercase keys, deduplicated in order. */
export function ensureLabels(
  scope: IssueWriteScope,
  projectKey: string,
  names: string[]
): string[] {
  const keys: string[] = []
  const insert = scope.db.prepare(
    'INSERT OR IGNORE INTO labels (project_key, name_lower, name, color) VALUES (?, ?, ?, ?)'
  )
  for (const raw of names) {
    const name = normalizeLabelName(raw)
    const lower = name.toLowerCase()
    if (keys.includes(lower)) {
      continue
    }
    const result = insert.run(projectKey, lower, name, issueLabelColorForName(name))
    if (Number(result.changes) > 0) {
      scope.touch(projectKey)
    }
    keys.push(lower)
  }
  return keys
}

export function replaceIssueLabels(
  scope: IssueWriteScope,
  issueUid: string,
  labelKeys: string[]
): void {
  scope.noteIssue(issueUid)
  scope.db.prepare('DELETE FROM issue_labels WHERE issue_uid = ?').run(issueUid)
  const insert = scope.db.prepare('INSERT INTO issue_labels (issue_uid, name_lower) VALUES (?, ?)')
  for (const key of labelKeys) {
    insert.run(issueUid, key)
  }
}

export function setLabelColor(
  scope: IssueWriteScope,
  projectKey: string,
  name: string,
  color: IssueLabelColor
): IssueLabel {
  const trimmed = normalizeLabelName(name)
  const lower = trimmed.toLowerCase()
  const existing = scope.db
    .prepare('SELECT name FROM labels WHERE project_key = ? AND name_lower = ?')
    .get(projectKey, lower)
  const canonical = existing ? readText(existing, 'name') : trimmed
  scope.db
    .prepare(
      `INSERT INTO labels (project_key, name_lower, name, color) VALUES (?, ?, ?, ?)
       ON CONFLICT(project_key, name_lower) DO UPDATE SET color = excluded.color`
    )
    .run(projectKey, lower, canonical, color)
  scope.touch(projectKey)
  return { name: canonical, color }
}

/** Catalog labels across the given projects; the first project's spelling and color win. */
export function listLabels(db: Database.Database, projectKeys: string[]): IssueLabel[] {
  const rows = db
    .prepare(
      `SELECT project_key, name_lower, name, color FROM labels
       WHERE project_key IN (SELECT value FROM json_each(?))
       ORDER BY name_lower, project_key`
    )
    .all(JSON.stringify(projectKeys))
  const seen = new Set<string>()
  const labels: IssueLabel[] = []
  for (const row of rows) {
    const lower = readText(row, 'name_lower')
    if (seen.has(lower)) {
      continue
    }
    seen.add(lower)
    labels.push({
      name: readText(row, 'name'),
      color: IssueLabelColorSchema.parse(readText(row, 'color'))
    })
  }
  return labels
}

function viewFromRow(row: SqliteRow): IssueSavedView {
  const filter: IssueSavedViewFilter = SavedViewFilterSchema.parse(
    JSON.parse(readText(row, 'filter_json'))
  )
  return {
    id: readText(row, 'id'),
    projectKey: readText(row, 'project_key'),
    name: readText(row, 'name'),
    filter,
    createdAt: readNumber(row, 'created_at')
  }
}

export function listSavedViews(db: Database.Database, projectKeys: string[]): IssueSavedView[] {
  return db
    .prepare(
      `SELECT id, project_key, name, filter_json, created_at FROM saved_views
       WHERE project_key IN (SELECT value FROM json_each(?))
       ORDER BY created_at, rowid`
    )
    .all(JSON.stringify(projectKeys))
    .map(viewFromRow)
}

export function upsertSavedView(
  scope: IssueWriteScope,
  projectKey: string,
  input: { id?: string; name: string; filter: IssueSavedViewFilter }
): IssueSavedView {
  const name = input.name.trim()
  if (name.length === 0) {
    throw new IssuesError('invalid_argument', 'View names cannot be empty')
  }
  const filterJson = JSON.stringify(input.filter)
  let id = input.id
  if (id !== undefined) {
    const existing = scope.db.prepare('SELECT project_key FROM saved_views WHERE id = ?').get(id)
    if (!existing || readText(existing, 'project_key') !== projectKey) {
      throw new IssuesError('not_found', 'Saved view not found')
    }
    scope.db
      .prepare('UPDATE saved_views SET name = ?, filter_json = ? WHERE id = ?')
      .run(name, filterJson, id)
  } else {
    id = randomUUID()
    scope.db
      .prepare(
        'INSERT INTO saved_views (id, project_key, name, filter_json, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(id, projectKey, name, filterJson, scope.now)
  }
  scope.touch(projectKey)
  const row = scope.db
    .prepare('SELECT id, project_key, name, filter_json, created_at FROM saved_views WHERE id = ?')
    .get(id)
  if (!row) {
    throw new Error('Saved view vanished inside its transaction')
  }
  return viewFromRow(row)
}

export function removeSavedView(scope: IssueWriteScope, id: string): void {
  const existing = scope.db.prepare('SELECT project_key FROM saved_views WHERE id = ?').get(id)
  if (!existing) {
    throw new IssuesError('not_found', 'Saved view not found')
  }
  scope.db.prepare('DELETE FROM saved_views WHERE id = ?').run(id)
  scope.touch(readText(existing, 'project_key'))
}
