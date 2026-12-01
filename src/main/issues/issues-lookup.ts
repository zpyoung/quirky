import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { IssuesError } from '../../shared/issues/issues-error'
import { parseIssueDisplayId } from '../../shared/issues/issue-ids'
import { readText } from './issues-row-mapping'

export type SubjectKind = 'issue' | 'decision'

function tableFor(kind: SubjectKind): 'issues' | 'decisions' {
  return kind === 'issue' ? 'issues' : 'decisions'
}

/**
 * Resolves a reference string to a uid: display id or alias inside the target's keys first, then a
 * display id by its unique prefix, then an alias that exists in exactly one project.
 */
export function findSubjectUid(
  db: Database.Database,
  reference: string,
  projectKeys: string[] | null,
  kind: SubjectKind
): string {
  const table = tableFor(kind)
  const parsed = parseIssueDisplayId(reference)
  const display = parsed && parsed.decision === (kind === 'decision') ? parsed : null

  if (projectKeys) {
    const keyList = JSON.stringify(projectKeys)
    if (display) {
      const row = db
        .prepare(
          `SELECT t.uid AS uid FROM ${table} t JOIN projects p ON p.project_key = t.project_key
           WHERE t.project_key IN (SELECT value FROM json_each(?)) AND p.prefix = ? AND t.number = ?`
        )
        .get(keyList, display.prefix, display.number)
      if (row) {
        return readText(row, 'uid')
      }
    }
    const aliasRows = db
      .prepare(
        `SELECT DISTINCT a.subject_uid AS uid, a.project_key AS project_key
         FROM aliases a JOIN ${table} t ON t.uid = a.subject_uid
         WHERE a.project_key IN (SELECT value FROM json_each(?)) AND a.alias = ? COLLATE NOCASE`
      )
      .all(keyList, reference)
    const scoped = singleUid(aliasRows, reference)
    if (scoped) {
      return scoped
    }
  }

  if (display) {
    const row = db
      .prepare(
        `SELECT t.uid AS uid FROM ${table} t JOIN projects p ON p.project_key = t.project_key
         WHERE p.prefix = ? AND t.number = ?`
      )
      .get(display.prefix, display.number)
    if (row) {
      return readText(row, 'uid')
    }
  }

  const aliasRows = db
    .prepare(
      `SELECT DISTINCT a.subject_uid AS uid, a.project_key AS project_key
       FROM aliases a JOIN ${table} t ON t.uid = a.subject_uid
       WHERE a.alias = ? COLLATE NOCASE`
    )
    .all(reference)
  const unscoped = singleUid(aliasRows, reference)
  if (unscoped) {
    return unscoped
  }
  throw new IssuesError('not_found', `No ${kind} matches ${reference}`)
}

function singleUid(rows: SqliteRow[], reference: string): string | null {
  if (rows.length === 0) {
    return null
  }
  if (rows.length > 1) {
    throw new IssuesError('ambiguous', `${reference} matches more than one project`, {
      candidates: rows.map((row) => ({
        projectKey: readText(row, 'project_key'),
        uid: readText(row, 'uid')
      }))
    })
  }
  return readText(rows[0], 'uid')
}
