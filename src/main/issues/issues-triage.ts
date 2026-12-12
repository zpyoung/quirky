import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type {
  IssueActivity,
  IssueRecord,
  IssueSummary,
  IssueTriageItem,
  IssueTriageResult,
  LedgerConversionSummary
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import { activityFromRow } from './issues-activity'
import { duplicateHints } from './issues-duplicates'
import { readProjects } from './issues-projects'
import {
  hydrateIssues,
  ISSUE_COLUMNS,
  parseJsonRecord,
  readNumberOrNull,
  readText,
  readTextOrNull
} from './issues-row-mapping'

const DAY_MS = 86_400_000
const DUPLICATE_HINT_LIMIT = 3
const CHANGED_BY_AGENTS_LIMIT = 50

function staleCutoff(now: number, staleDays: number): number {
  return now - staleDays * DAY_MS
}

/** Triage-status issues followed by stale backlog issues, each queue oldest first. */
export function triageItems(
  db: Database.Database,
  projectKeys: string[],
  now: number
): IssueTriageItem[] {
  const items: IssueTriageItem[] = []
  const stale: IssueTriageItem[] = []
  for (const project of readProjects(db, projectKeys)) {
    const rows = db
      .prepare(
        `SELECT ${ISSUE_COLUMNS} FROM issues
         WHERE project_key = ?
           AND (status = 'triage' OR (status = 'backlog' AND last_touched_at < ?))
         ORDER BY created_at, number`
      )
      .all(project.projectKey, staleCutoff(now, project.staleDays))
    for (const issue of hydrateIssues(db, rows)) {
      const entry: IssueTriageItem = {
        issue,
        stale: issue.status === 'backlog',
        duplicateHint: duplicateHints(db, issue, DUPLICATE_HINT_LIMIT)
      }
      if (entry.stale) {
        stale.push(entry)
      } else {
        items.push(entry)
      }
    }
  }
  return [...items, ...stale]
}

function isTriageRelevantChange(activity: IssueActivity): boolean {
  const from = activity.from?.status
  const to = activity.to?.status
  if (to === 'done' || to === 'canceled') {
    return true
  }
  return from === 'triage' && (to === 'backlog' || to === 'todo')
}

/** Agent-made status changes since each project's last triage visit, newest first, undone ones left out. */
export function changedByAgents(
  db: Database.Database,
  projectKeys: string[]
): IssueTriageResult['changedByAgents'] {
  const keyList = JSON.stringify(projectKeys)
  const undone = new Set<string>()
  for (const row of db
    .prepare(
      `SELECT a.to_json AS to_json FROM activity a JOIN issues i ON i.uid = a.subject_uid
       WHERE a.type = 'undo' AND i.project_key IN (SELECT value FROM json_each(?))`
    )
    .all(keyList)) {
    const undoes = parseJsonRecord(readTextOrNull(row, 'to_json'))?.undoes
    if (typeof undoes === 'string') {
      undone.add(undoes)
    }
  }
  const rows = db
    .prepare(
      `SELECT a.id AS id, a.subject_uid AS subject_uid, a.at AS at, a.actor_json AS actor_json,
         a.type AS type, a.body AS body, a.from_json AS from_json, a.to_json AS to_json
       FROM activity a
       JOIN issues i ON i.uid = a.subject_uid
       JOIN projects p ON p.project_key = i.project_key
       WHERE a.type = 'status'
         AND i.project_key IN (SELECT value FROM json_each(?))
         AND a.at > COALESCE(p.triage_seen_at, 0)
       ORDER BY a.rowid DESC`
    )
    .all(keyList)
  const picked: IssueActivity[] = []
  for (const row of rows) {
    if (picked.length >= CHANGED_BY_AGENTS_LIMIT) {
      break
    }
    if (undone.has(readText(row, 'id'))) {
      continue
    }
    const activity = activityFromRow(row, '')
    if (activity.actor.kind !== 'human' && isTriageRelevantChange(activity)) {
      picked.push(activity)
    }
  }
  const issues = new Map<string, IssueRecord>()
  const uids = [...new Set(picked.map((activity) => activity.subjectUid))]
  const issueRows = db
    .prepare(`SELECT ${ISSUE_COLUMNS} FROM issues WHERE uid IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(uids))
  for (const issue of hydrateIssues(db, issueRows)) {
    issues.set(issue.uid, issue)
  }
  const result: IssueTriageResult['changedByAgents'] = []
  for (const activity of picked) {
    const issue = issues.get(activity.subjectUid)
    if (issue) {
      result.push({ activity: { ...activity, subjectId: issue.id }, issue })
    }
  }
  return result
}

export function markTriageSeen(scope: IssueWriteScope, projectKeys: string[]): void {
  const update = scope.db.prepare('UPDATE projects SET triage_seen_at = ? WHERE project_key = ?')
  for (const project of readProjects(scope.db, projectKeys)) {
    update.run(scope.now, project.projectKey)
    scope.touch(project.projectKey)
  }
}

export function buildSummary(
  db: Database.Database,
  projectKeys: string[],
  now: number,
  revision: number,
  lastConversion: LedgerConversionSummary | null
): IssueSummary {
  const perProject = readProjects(db, projectKeys).map((project) => {
    const count = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'triage' THEN 1 ELSE 0 END) AS triage,
           SUM(CASE WHEN status = 'backlog' AND last_touched_at < ? THEN 1 ELSE 0 END) AS stale,
           SUM(CASE WHEN status NOT IN ('done', 'canceled') THEN 1 ELSE 0 END) AS open
         FROM issues WHERE project_key = ?`
      )
      .get(staleCutoff(now, project.staleDays), project.projectKey)
    return {
      projectKey: project.projectKey,
      prefix: project.prefix,
      triageCount: count ? readNumberOrZero(count, 'triage') + readNumberOrZero(count, 'stale') : 0,
      openCount: count ? readNumberOrZero(count, 'open') : 0,
      workflowPendingCount: workflowPendingCount(db, project.projectKey)
    }
  })
  return { revision, perProject, lastConversion }
}

/** Open workflow approvals plus revisions waiting for review. */
function workflowPendingCount(db: Database.Database, projectKey: string): number {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM workflow_offers o
            JOIN workflow_runs r ON r.id = o.run_id
            WHERE o.status = 'open' AND r.project_key = ?) +
         (SELECT COUNT(*) FROM workflow_revisions v
            JOIN workflows w ON w.uid = v.workflow_uid
            WHERE v.status = 'proposed' AND w.project_key = ?) AS pending`
    )
    .get(projectKey, projectKey)
  return row ? readNumberOrZero(row, 'pending') : 0
}

function readNumberOrZero(row: SqliteRow, column: string): number {
  return readNumberOrNull(row, column) ?? 0
}
