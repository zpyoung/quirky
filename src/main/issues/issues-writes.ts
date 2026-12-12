import { randomUUID } from 'node:crypto'
import type Database from '../sqlite/sync-database'
import { IssuesError } from '../../shared/issues/issues-error'
import {
  isIssueClosed,
  type IssueActor,
  type IssueCancelReason,
  type IssueKind,
  type IssueLocation,
  type IssuePriority,
  type IssueRecord,
  type IssueStatus
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import { ensureLabels, replaceIssueLabels } from './issues-labels-views'

export type IssueInsert = {
  projectKey: string
  number: number
  kind: IssueKind
  title: string
  description: string
  status: IssueStatus
  cancelReason: IssueCancelReason | null
  priority: IssuePriority
  location: IssueLocation | null
  filedBy: IssueActor
  labels: string[]
  createdAt?: number
  updatedAt?: number
  lastTouchedAt?: number
}

export type IssueRowPatch = {
  title?: string
  description?: string
  kind?: IssueKind
  priority?: IssuePriority
  status?: IssueStatus
  cancelReason?: IssueCancelReason | null
  location?: IssueLocation | null
  workedBy?: IssueActor | null
}

export type StatusChange = {
  patch: IssueRowPatch
  from: Record<string, unknown>
  to: Record<string, unknown>
}

/** Parses `path` or `path:line`; the line is only taken when the suffix is a positive integer. */
export function parseLocationInput(location: string): IssueLocation {
  const colon = location.lastIndexOf(':')
  if (colon <= 0) {
    return { path: location }
  }
  const line = Number(location.slice(colon + 1))
  if (!Number.isInteger(line) || line < 1) {
    throw new IssuesError('invalid_argument', 'Location must be "path" or "path:line"')
  }
  return { path: location.slice(0, colon), line }
}

export function insertIssueRow(scope: IssueWriteScope, insert: IssueInsert): string {
  const uid = randomUUID()
  scope.noteIssue(uid)
  const createdAt = insert.createdAt ?? scope.now
  const lastTouchedAt = insert.lastTouchedAt ?? createdAt
  const { lineage } = scope.origin
  scope.db
    .prepare(
      `INSERT INTO issues (uid, project_key, number, kind, title, description, status, cancel_reason,
         priority, location_json, filed_by_json, worked_by_json, revision, created_at, updated_at,
         last_touched_at, last_external_touch_at, status_changed_at, automation_depth,
         automation_origin_run_id, automation_origin_step_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      uid,
      insert.projectKey,
      insert.number,
      insert.kind,
      insert.title,
      insert.description,
      insert.status,
      insert.cancelReason,
      insert.priority,
      insert.location ? JSON.stringify(insert.location) : null,
      JSON.stringify(insert.filedBy),
      createdAt,
      insert.updatedAt ?? createdAt,
      lastTouchedAt,
      lastTouchedAt,
      createdAt,
      lineage?.depth ?? 0,
      lineage?.runId ?? null,
      lineage?.stepId ?? null
    )
  replaceIssueLabels(scope, uid, ensureLabels(scope, insert.projectKey, insert.labels))
  scope.touch(insert.projectKey)
  return uid
}

/**
 * Writes changed columns, bumps the issue revision, and stamps updated and last-touched times.
 * Only a direct write counts as an outside touch; the engine's own writes leave
 * `last_external_touch_at` alone.
 */
export function patchIssueRow(
  scope: IssueWriteScope,
  issue: Pick<IssueRecord, 'uid' | 'projectKey'>,
  patch: IssueRowPatch,
  options: { bumpRevision: boolean } = { bumpRevision: true }
): void {
  scope.noteIssue(issue.uid)
  const sets: string[] = ['updated_at = ?', 'last_touched_at = ?']
  const values: Database.BindValue[] = [scope.now, scope.now]
  if (scope.origin.kind === 'direct') {
    sets.push('last_external_touch_at = ?')
    values.push(scope.now)
  }
  const assign = (column: string, value: Database.BindValue): void => {
    sets.push(`${column} = ?`)
    values.push(value)
  }
  if (patch.title !== undefined) {
    assign('title', patch.title)
  }
  if (patch.description !== undefined) {
    assign('description', patch.description)
  }
  if (patch.kind !== undefined) {
    assign('kind', patch.kind)
  }
  if (patch.priority !== undefined) {
    assign('priority', patch.priority)
  }
  if (patch.status !== undefined) {
    assign('status', patch.status)
    assign('status_changed_at', scope.now)
  }
  if (patch.cancelReason !== undefined) {
    assign('cancel_reason', patch.cancelReason)
  }
  if (patch.location !== undefined) {
    assign('location_json', patch.location ? JSON.stringify(patch.location) : null)
  }
  if (patch.workedBy !== undefined) {
    assign('worked_by_json', patch.workedBy ? JSON.stringify(patch.workedBy) : null)
  }
  if (options.bumpRevision) {
    sets.push('revision = revision + 1')
  }
  scope.db.prepare(`UPDATE issues SET ${sets.join(', ')} WHERE uid = ?`).run(...values, issue.uid)
  scope.touch(issue.projectKey)
}

/** Records a comment-like touch: only the touch times move, so edit conflicts stay unaffected. */
export function touchIssueRow(
  scope: IssueWriteScope,
  issue: Pick<IssueRecord, 'uid' | 'projectKey'>
): void {
  scope.noteIssue(issue.uid)
  if (scope.origin.kind === 'direct') {
    scope.db
      .prepare('UPDATE issues SET last_touched_at = ?, last_external_touch_at = ? WHERE uid = ?')
      .run(scope.now, scope.now, issue.uid)
  } else {
    scope.db
      .prepare('UPDATE issues SET last_touched_at = ? WHERE uid = ?')
      .run(scope.now, issue.uid)
  }
  scope.touch(issue.projectKey)
}

/**
 * Plans a status move: canceling needs a reason, any other status clears it, and closing an
 * issue ends its claim. Returns null when nothing would change.
 */
export function planStatusChange(
  before: IssueRecord,
  status: IssueStatus,
  cancelReason: IssueCancelReason | undefined
): StatusChange | null {
  let nextReason: IssueCancelReason | null = null
  if (status === 'canceled') {
    nextReason = cancelReason ?? (before.status === 'canceled' ? before.cancelReason : null)
    if (nextReason === null) {
      throw new IssuesError('invalid_argument', 'cancelReason is required when canceling an issue')
    }
  }
  if (before.status === status && before.cancelReason === nextReason) {
    return null
  }
  return {
    patch: {
      status,
      cancelReason: nextReason,
      ...(isIssueClosed(status) ? { workedBy: null } : {})
    },
    from: { status: before.status, cancelReason: before.cancelReason },
    to: { status, cancelReason: nextReason }
  }
}
