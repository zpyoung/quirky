import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueStartWorkInput } from '../../shared/rpc-contract/issues-params'
import {
  ISSUE_PRIORITIES,
  type IssueActor,
  type IssueRecord,
  type IssueSessionRef
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import { putLinkRow } from './issues-relations'
import { readText, requireIssue } from './issues-row-mapping'
import { patchIssueRow, planStatusChange } from './issues-writes'

const PRIORITY_RANK_SQL = `CASE priority ${ISSUE_PRIORITIES.map((priority, rank) => `WHEN '${priority}' THEN ${rank}`).join(' ')} END`

function sessionHasReference(session: IssueSessionRef): boolean {
  return Boolean(session.terminalHandle ?? session.paneKey ?? session.agentSessionId)
}

/** Moves the issue to in-progress for `worker` and records one claim row on it. */
function beginWork(
  scope: IssueWriteScope,
  issue: IssueRecord,
  worker: IssueActor,
  recordedBy: IssueActor
): void {
  const change = planStatusChange(issue, 'in_progress', undefined)
  patchIssueRow(scope, issue, { ...change?.patch, workedBy: worker })
  writeActivity(scope, {
    subjectUid: issue.uid,
    actor: recordedBy,
    type: 'claim',
    from: { status: issue.status, cancelReason: issue.cancelReason },
    to: { status: 'in_progress', cancelReason: null, workedBy: worker.kind }
  })
}

/**
 * Picks the highest-priority, lowest-numbered todo issue that no open `blocks` relation holds
 * back. Runs inside the caller's immediate transaction, so concurrent claims serialize.
 */
export function claimNextReady(
  scope: IssueWriteScope,
  projectKey: string,
  actor: IssueActor
): IssueRecord | null {
  const row = scope.db
    .prepare(
      `SELECT uid FROM issues i
       WHERE project_key = ? AND status = 'todo'
         AND NOT EXISTS (
           SELECT 1 FROM relations r JOIN issues b ON b.uid = r.from_uid
           WHERE r.kind = 'blocks' AND r.to_uid = i.uid AND b.status NOT IN ('done', 'canceled')
         )
       ORDER BY ${PRIORITY_RANK_SQL}, number
       LIMIT 1`
    )
    .get(projectKey)
  if (!row) {
    return null
  }
  const issue = requireIssue(scope.db, readText(row, 'uid'))
  beginWork(scope, issue, actor, actor)
  if (actor.kind === 'agent' && sessionHasReference(actor.session)) {
    putLinkRow(scope, issue.uid, { kind: 'session', session: actor.session, label: actor.tool })
  }
  return requireIssue(scope.db, issue.uid)
}

/** Renderer Start work: the launched agent becomes the worker, the clicking actor the recorder. */
export function startWorkOnIssue(
  scope: IssueWriteScope,
  issue: IssueRecord,
  input: IssueStartWorkInput,
  actor: IssueActor
): void {
  if (!input.agent) {
    throw new IssuesError('invalid_argument', 'An agent is required to start work')
  }
  if (input.ifRevision !== undefined && input.ifRevision !== issue.revision) {
    throw new IssuesError('conflict', 'Issue was changed by someone else', { current: issue })
  }
  const worktreeId = input.worktree?.worktreeId ?? input.session.worktreeId
  const worker: IssueActor = {
    kind: 'agent',
    tool: input.agent,
    model: null,
    session: input.session,
    ...(worktreeId ? { worktreeId } : {}),
    ...(input.worktree?.branch ? { branch: input.worktree.branch } : {})
  }
  beginWork(scope, issue, worker, actor)
  if (input.worktree) {
    putLinkRow(scope, issue.uid, {
      kind: 'worktree',
      worktreeId: input.worktree.worktreeId,
      name: input.worktree.name,
      ...(input.worktree.branch ? { branch: input.worktree.branch } : {})
    })
  }
  putLinkRow(scope, issue.uid, {
    kind: 'session',
    session: input.session,
    label: input.sessionLabel
  })
}
