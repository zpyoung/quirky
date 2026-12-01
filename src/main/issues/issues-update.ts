import { z } from 'zod'
import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueUpdateInput } from '../../shared/rpc-contract/issues-params'
import {
  ISSUE_CANCEL_REASONS,
  ISSUE_STATUSES,
  type IssueActor,
  type IssueRecord
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import { ensureLabels, replaceIssueLabels } from './issues-labels-views'
import { parseJsonRecord, readText, readTextOrNull, requireIssue } from './issues-row-mapping'
import {
  parseLocationInput,
  patchIssueRow,
  planStatusChange,
  type IssueRowPatch
} from './issues-writes'

const StatusSchema = z.enum(ISSUE_STATUSES)
const CancelReasonSchema = z.enum(ISSUE_CANCEL_REASONS).nullable()

function sameLabelSet(left: string[], right: string[]): boolean {
  const normalize = (names: string[]) => names.map((name) => name.trim().toLowerCase()).sort()
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right))
}

function sameLocation(a: IssueRecord['location'], b: IssueRecord['location']): boolean {
  return a?.path === b?.path && a?.line === b?.line
}

/**
 * Applies an edit and records it. A stale `ifRevision` throws conflict carrying the current
 * record. Returns false when nothing changed, so callers can skip the revision bump.
 */
export function updateIssue(
  scope: IssueWriteScope,
  before: IssueRecord,
  input: IssueUpdateInput,
  actor: IssueActor
): boolean {
  if (input.ifRevision !== undefined && input.ifRevision !== before.revision) {
    throw new IssuesError('conflict', 'Issue was changed by someone else', { current: before })
  }
  const patch: IssueRowPatch = {}
  const from: Record<string, unknown> = {}
  const to: Record<string, unknown> = {}
  const nextTitle = input.title?.trim()
  if (nextTitle === '') {
    throw new IssuesError('invalid_argument', 'Title cannot be empty')
  }
  if (nextTitle !== undefined && nextTitle !== before.title) {
    patch.title = nextTitle
    from.title = before.title
    to.title = nextTitle
  }
  if (input.description !== undefined && input.description !== before.description) {
    patch.description = input.description
    from.description = before.description
    to.description = input.description
  }
  if (input.kind !== undefined && input.kind !== before.kind) {
    patch.kind = input.kind
    from.kind = before.kind
    to.kind = input.kind
  }
  if (input.priority !== undefined && input.priority !== before.priority) {
    patch.priority = input.priority
    from.priority = before.priority
    to.priority = input.priority
  }
  if (input.location !== undefined) {
    const next = input.location === null ? null : parseLocationInput(input.location)
    if (!sameLocation(next, before.location)) {
      patch.location = next
      from.location = before.location
      to.location = next
    }
  }
  const beforeLabels = before.labels.map((label) => label.name)
  const labelChange =
    input.labels !== undefined && !sameLabelSet(input.labels, beforeLabels) ? input.labels : null
  if (labelChange) {
    from.labels = beforeLabels
    to.labels = labelChange.map((name) => name.trim())
  }
  const statusChange = input.status
    ? planStatusChange(before, input.status, input.cancelReason)
    : null
  const hasEdit = Object.keys(to).length > 0
  if (!hasEdit && !statusChange && !input.keep) {
    return false
  }

  if (statusChange) {
    Object.assign(patch, statusChange.patch)
  }
  patchIssueRow(scope, before, patch)
  if (labelChange) {
    replaceIssueLabels(scope, before.uid, ensureLabels(scope, before.projectKey, labelChange))
  }
  if (statusChange) {
    writeActivity(scope, {
      subjectUid: before.uid,
      actor,
      type: 'status',
      from: statusChange.from,
      to: statusChange.to
    })
  }
  if (hasEdit) {
    writeActivity(scope, { subjectUid: before.uid, actor, type: 'edit', from, to })
  } else if (input.keep && !statusChange) {
    writeActivity(scope, { subjectUid: before.uid, actor, type: 'edit', to: { keptAt: scope.now } })
  }
  return true
}

export function addComment(
  scope: IssueWriteScope,
  issue: IssueRecord,
  body: string,
  actor: IssueActor
): void {
  writeActivity(scope, { subjectUid: issue.uid, actor, type: 'comment', body })
}

/**
 * Reverts the status move recorded by `activityId`. Conflicts when the issue left the state that
 * move produced or any later status, claim or undo exists, so a later decision is never
 * overwritten even if the status cycled back.
 */
export function undoStatusChange(
  scope: IssueWriteScope,
  activityId: string,
  actor: IssueActor
): IssueRecord {
  const row = scope.db
    .prepare('SELECT subject_uid, type, from_json, to_json FROM activity WHERE id = ?')
    .get(activityId)
  if (!row) {
    throw new IssuesError('not_found', 'Activity not found')
  }
  const issueRow = scope.db
    .prepare('SELECT uid FROM issues WHERE uid = ?')
    .get(readText(row, 'subject_uid'))
  if (readText(row, 'type') !== 'status' || !issueRow) {
    throw new IssuesError('invalid_argument', 'Only issue status changes can be undone')
  }
  const issue = requireIssue(scope.db, readText(issueRow, 'uid'))
  const from = parseJsonRecord(readTextOrNull(row, 'from_json')) ?? {}
  const to = parseJsonRecord(readTextOrNull(row, 'to_json')) ?? {}
  if (issue.status !== to.status || issue.cancelReason !== (to.cancelReason ?? null)) {
    throw new IssuesError('conflict', 'The issue status changed after this activity', {
      current: issue
    })
  }
  const laterStatus = scope.db
    .prepare(
      `SELECT 1 FROM activity
       WHERE subject_uid = ? AND type IN ('status', 'claim', 'undo') AND rowid > (SELECT rowid FROM activity WHERE id = ?)
       LIMIT 1`
    )
    .get(issue.uid, activityId)
  if (laterStatus) {
    throw new IssuesError('conflict', 'The issue status changed after this activity', {
      current: issue
    })
  }
  const restoredStatus = StatusSchema.parse(from.status)
  const restoredReason = CancelReasonSchema.parse(from.cancelReason ?? null)
  const change = planStatusChange(issue, restoredStatus, restoredReason ?? undefined)
  if (!change) {
    return issue
  }
  patchIssueRow(scope, issue, change.patch)
  writeActivity(scope, {
    subjectUid: issue.uid,
    actor,
    type: 'undo',
    from: change.from,
    to: { ...change.to, undoes: activityId }
  })
  return requireIssue(scope.db, issue.uid)
}
