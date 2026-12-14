import { IssuesError } from './issues-error'
import type { IssueActor, IssueLinkedWork, IssueRecord, IssueRelationKind } from './issue-types'
import type { IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import { parseLinkedWork, readText } from './issues-row-mapping'
import { patchIssueRow, planStatusChange, touchIssueRow } from './issues-writes'

export function assertRelatable(source: IssueRecord, target: IssueRecord): void {
  if (source.uid === target.uid) {
    throw new IssuesError('invalid_argument', 'An issue cannot relate to itself')
  }
  if (source.projectKey !== target.projectKey) {
    throw new IssuesError('invalid_argument', 'Related issues must belong to the same project')
  }
}

function relationExists(
  scope: IssueWriteScope,
  fromUid: string,
  kind: IssueRelationKind,
  toUid: string
): boolean {
  const symmetric = kind === 'related'
  const row = scope.db
    .prepare(
      `SELECT 1 AS present FROM relations
       WHERE kind = ? AND ((from_uid = ? AND to_uid = ?) OR (? = 1 AND from_uid = ? AND to_uid = ?))`
    )
    .get(kind, fromUid, toUid, symmetric ? 1 : 0, toUid, fromUid)
  return row !== undefined
}

/**
 * Stores one relation row and records it as activity on the source. Adding `duplicate_of`
 * cancels the source as a duplicate in the same transaction. Returns whether anything changed.
 */
export function addRelation(
  scope: IssueWriteScope,
  source: IssueRecord,
  kind: IssueRelationKind,
  target: IssueRecord,
  actor: IssueActor
): boolean {
  assertRelatable(source, target)
  if (relationExists(scope, source.uid, kind, target.uid)) {
    return false
  }
  scope.db
    .prepare('INSERT INTO relations (from_uid, kind, to_uid) VALUES (?, ?, ?)')
    .run(source.uid, kind, target.uid)
  writeActivity(scope, {
    subjectUid: source.uid,
    actor,
    type: 'relation',
    to: { kind, otherId: target.id }
  })
  const cancel = kind === 'duplicate_of' ? planStatusChange(source, 'canceled', 'duplicate') : null
  patchIssueRow(scope, source, cancel?.patch ?? {})
  if (cancel) {
    writeActivity(scope, {
      subjectUid: source.uid,
      actor,
      type: 'status',
      from: cancel.from,
      to: cancel.to
    })
  }
  return true
}

/** Removing a relation never changes status, even for `duplicate_of`. */
export function removeRelation(
  scope: IssueWriteScope,
  source: IssueRecord,
  kind: IssueRelationKind,
  target: IssueRecord,
  actor: IssueActor
): boolean {
  assertRelatable(source, target)
  const symmetric = kind === 'related'
  const result = scope.db
    .prepare(
      `DELETE FROM relations
       WHERE kind = ? AND ((from_uid = ? AND to_uid = ?) OR (? = 1 AND from_uid = ? AND to_uid = ?))`
    )
    .run(kind, source.uid, target.uid, symmetric ? 1 : 0, target.uid, source.uid)
  if (Number(result.changes) === 0) {
    return false
  }
  writeActivity(scope, {
    subjectUid: source.uid,
    actor,
    type: 'relation',
    from: { kind, otherId: target.id }
  })
  patchIssueRow(scope, source, {})
  return true
}

export function linkKeyFor(work: IssueLinkedWork): string {
  switch (work.kind) {
    case 'external':
      return JSON.stringify([work.kind, work.provider, work.reference])
    case 'worktree':
      return `worktree:${work.worktreeId}`
    case 'pr':
      return `pr:${work.provider}:${work.number}`
    case 'session':
      return `session:${work.session.agentSessionId ?? work.session.terminalHandle ?? work.session.paneKey ?? work.label}`
  }
}

/** Stores a link without activity, for callers that record their own claim row. */
export function putLinkRow(scope: IssueWriteScope, issueUid: string, work: IssueLinkedWork): void {
  scope.db
    .prepare(
      `INSERT INTO links (issue_uid, link_key, work_json) VALUES (?, ?, ?)
       ON CONFLICT(issue_uid, link_key) DO UPDATE SET work_json = excluded.work_json`
    )
    .run(issueUid, linkKeyFor(work), JSON.stringify(work))
}

/**
 * Inserts or refreshes a linked-work entry. A repeated identical link writes nothing, so PR
 * polling does not churn activity or reset edit revisions.
 */
export function upsertLink(
  scope: IssueWriteScope,
  issue: IssueRecord,
  work: IssueLinkedWork,
  actor: IssueActor
): boolean {
  const key = linkKeyFor(work)
  const existing = scope.db
    .prepare('SELECT work_json FROM links WHERE issue_uid = ? AND link_key = ?')
    .get(issue.uid, key)
  const json = JSON.stringify(work)
  if (existing && readText(existing, 'work_json') === json) {
    return false
  }
  putLinkRow(scope, issue.uid, work)
  writeActivity(scope, {
    subjectUid: issue.uid,
    actor,
    type: 'link',
    ...(existing ? { from: { work: parseLinkedWork(readText(existing, 'work_json')) } } : {}),
    to: { work }
  })
  touchIssueRow(scope, issue)
  return true
}

export function removeLink(
  scope: IssueWriteScope,
  issue: IssueRecord,
  work: IssueLinkedWork,
  actor: IssueActor
): boolean {
  const key = linkKeyFor(work)
  const existing = scope.db
    .prepare('SELECT work_json FROM links WHERE issue_uid = ? AND link_key = ?')
    .get(issue.uid, key)
  if (!existing) {
    return false
  }
  scope.db.prepare('DELETE FROM links WHERE issue_uid = ? AND link_key = ?').run(issue.uid, key)
  writeActivity(scope, {
    subjectUid: issue.uid,
    actor,
    type: 'link',
    from: { work: parseLinkedWork(readText(existing, 'work_json')) }
  })
  touchIssueRow(scope, issue)
  return true
}
