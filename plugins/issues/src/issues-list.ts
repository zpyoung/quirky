import type { DatabaseSync } from 'node:sqlite'
import type { IssueListQuery } from './issues-params'
import { issuePriorityRank, type IssueRecord } from './issue-types'
import { loadIssuesForProjects, readText } from './issues-row-mapping'

export const DEFAULT_LIST_LIMIT = 500

/** Uids of issues an open `blocks` relation still holds back. */
function blockedIssueUids(db: DatabaseSync, projectKeys: string[]): Set<string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT r.to_uid AS uid FROM relations r JOIN issues b ON b.uid = r.from_uid
       JOIN issues target ON target.uid = r.to_uid AND target.project_key = b.project_key
       WHERE b.project_key IN (SELECT value FROM json_each(?))
         AND r.kind = 'blocks' AND b.status NOT IN ('done', 'canceled')`
    )
    .all(JSON.stringify(projectKeys))
  return new Set(rows.map((row) => readText(row, 'uid')))
}

function matchesText(issue: IssueRecord, text: string): boolean {
  const needle = text.trim().toLowerCase()
  if (needle.length === 0) {
    return true
  }
  const haystack = [issue.id, issue.title, issue.description, ...issue.labels.map((l) => l.name)]
  return haystack.some((part) => part.toLowerCase().includes(needle))
}

function touchesWorktree(issue: IssueRecord, worktreeId: string): boolean {
  if (
    issue.workedBy &&
    'worktreeId' in issue.workedBy &&
    issue.workedBy.worktreeId === worktreeId
  ) {
    return true
  }
  return issue.linkedWork.some(
    (work) =>
      (work.kind === 'worktree' && work.worktreeId === worktreeId) ||
      (work.kind === 'session' && work.session.worktreeId === worktreeId)
  )
}

/** Filters, orders by priority then number, and applies the limit; results span all given keys. */
export function listIssues(
  db: DatabaseSync,
  query: IssueListQuery,
  projectKeys: string[]
): IssueRecord[] {
  const blocked = query.readyOnly ? blockedIssueUids(db, projectKeys) : null
  const labelFilter = query.label?.map((label) => label.trim().toLowerCase())
  const matching = loadIssuesForProjects(db, projectKeys, query.status).filter((issue) => {
    if (query.kind && !query.kind.includes(issue.kind)) {
      return false
    }
    if (query.priority && !query.priority.includes(issue.priority)) {
      return false
    }
    if (
      labelFilter &&
      !issue.labels.some((label) => labelFilter.includes(label.name.toLowerCase()))
    ) {
      return false
    }
    if (query.filedBy) {
      const filer = issue.filedBy.kind === 'human' ? 'human' : 'agent'
      if (!query.filedBy.includes(filer)) {
        return false
      }
    }
    if (query.worktreeId && !touchesWorktree(issue, query.worktreeId)) {
      return false
    }
    if (query.text && !matchesText(issue, query.text)) {
      return false
    }
    if (blocked && (issue.status !== 'todo' || blocked.has(issue.uid))) {
      return false
    }
    return true
  })
  matching.sort(
    (a, b) =>
      issuePriorityRank(a.priority) - issuePriorityRank(b.priority) ||
      a.number - b.number ||
      a.projectKey.localeCompare(b.projectKey)
  )
  return matching.slice(0, query.limit ?? DEFAULT_LIST_LIMIT)
}
