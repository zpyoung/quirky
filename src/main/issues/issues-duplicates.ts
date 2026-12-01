import type Database from '../sqlite/sync-database'
import {
  issuesLookDuplicate,
  type IssueSimilarityInput
} from '../../shared/issues/issue-similarity'
import {
  ISSUE_DUPLICATE_CLOSED_WINDOW_DAYS,
  type IssueRecord
} from '../../shared/issues/issue-types'
import {
  hydrateIssues,
  ISSUE_COLUMNS,
  parseLocation,
  readText,
  readTextOrNull
} from './issues-row-mapping'

const DAY_MS = 86_400_000

/** Open issues plus those closed in the last 30 days that look like the candidate. */
export function findDuplicateMatches(
  db: Database.Database,
  projectKey: string,
  candidate: IssueSimilarityInput,
  now: number
): IssueRecord[] {
  const cutoff = now - ISSUE_DUPLICATE_CLOSED_WINDOW_DAYS * DAY_MS
  const rows = db
    .prepare(
      `SELECT ${ISSUE_COLUMNS} FROM issues
       WHERE project_key = ?
         AND (
           status NOT IN ('done', 'canceled')
           OR COALESCE(
             (SELECT MAX(a.at) FROM activity a
              WHERE a.subject_uid = issues.uid AND a.type IN ('status', 'undo')
                AND json_extract(a.to_json, '$.status') IN ('done', 'canceled')),
             created_at
           ) >= ?
         )
       ORDER BY number`
    )
    .all(projectKey, cutoff)
  const matching = rows.filter((row) =>
    issuesLookDuplicate(candidate, {
      title: readText(row, 'title'),
      location: parseLocation(readTextOrNull(row, 'location_json'))
    })
  )
  return hydrateIssues(db, matching)
}

/** Up to `limit` other non-canceled issues that look like `issue`, as lightweight hints. */
export function duplicateHints(
  db: Database.Database,
  issue: IssueRecord,
  limit: number
): { id: string; title: string; status: IssueRecord['status'] }[] {
  const rows = db
    .prepare(
      `SELECT ${ISSUE_COLUMNS} FROM issues
       WHERE project_key = ? AND uid <> ? AND status <> 'canceled'
       ORDER BY number`
    )
    .all(issue.projectKey, issue.uid)
  const matching = rows.filter((row) =>
    issuesLookDuplicate(issue, {
      title: readText(row, 'title'),
      location: parseLocation(readTextOrNull(row, 'location_json'))
    })
  )
  return hydrateIssues(db, matching.slice(0, limit)).map((match) => ({
    id: match.id,
    title: match.title,
    status: match.status
  }))
}
