import { IssuesError } from './issues-error'
import type { IssueStartWorkInput } from './issues-params'
import {
  ISSUE_PRIORITIES,
  type IssueActor,
  type IssueRecord,
  type IssueSessionRef
} from './issue-types'
import type { IssueWriteScope } from './issue-store'
import { writeActivity } from './issues-activity'
import { putLinkRow } from './issues-relations'
import { readText, requireIssue } from './issues-row-mapping'
import { patchIssueRow, planStatusChange } from './issues-writes'
import { workflowAttention } from './workflows/workflow-alerts'
import { workflowNameAt } from './workflows/workflow-definitions'
import { TxEffects, newId } from './workflows/workflow-engine-context'
import { hasLaunched } from './workflows/workflow-holds'
import { reservationOf } from './workflows/workflow-reservations'
import { endRun } from './workflows/workflow-run-finish'
import { WORKFLOW_IN_FLIGHT_RUN_STATES } from './workflows/workflow-run-types'

export const MANUAL_RESERVATION_TTL_MS = 10 * 60_000

/** A workflow run a manual start ended before it launched, with the offers whose cards must go. */
export type DroppedWorkflowRun = { runId: string; offerIds: string[] }

const PRIORITY_RANK_SQL = `CASE priority ${ISSUE_PRIORITIES.map((priority, rank) => `WHEN '${priority}' THEN ${rank}`).join(' ')} END`

function sessionHasReference(session: IssueSessionRef): boolean {
  return Boolean(session.terminalHandle ?? session.paneKey ?? session.agentSessionId)
}

/** Moves the issue to in-progress for `worker` and records one claim row on it. */
export function beginWork(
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

function claimingRunOf(
  scope: IssueWriteScope,
  issueUid: string
): { id: string; workflowUid: string; workflowRev: number } | null {
  const row = scope.db
    .prepare(
      `SELECT id, workflow_uid, workflow_rev FROM workflow_runs
       WHERE issue_uid = ? AND claiming = 1 AND state IN (SELECT value FROM json_each(?))`
    )
    .get(issueUid, JSON.stringify(WORKFLOW_IN_FLIGHT_RUN_STATES))
  return row
    ? {
        id: readText(row, 'id'),
        workflowUid: readText(row, 'workflow_uid'),
        workflowRev: Number(row.workflow_rev)
      }
    : null
}

/**
 * Makes room for a manual start: a claiming run that has not launched is dropped, and one that
 * has, or a live reservation held by anyone else, refuses the start. Runs in the starter's
 * transaction, so a manual start and an automated launch can never both get past it.
 */
function clearWayForManualStart(scope: IssueWriteScope, issue: IssueRecord): DroppedWorkflowRun[] {
  if (reservationOf(scope.db, issue.uid, scope.now)?.holder === 'review') {
    throw new IssuesError('conflict', 'Check imported work in Reviews before starting again', {
      reason: 'import_review'
    })
  }
  const dropped: DroppedWorkflowRun[] = []
  const run = claimingRunOf(scope, issue.uid)
  if (run) {
    const name = workflowNameAt(scope.db, run.workflowUid, run.workflowRev)
    if (hasLaunched(scope.db, run.id)) {
      throw new IssuesError('conflict', `Workflow ${name} is already working this issue`, {
        reason: 'workflow_running',
        runId: run.id
      })
    }
    const offerIds = scope.db
      .prepare("SELECT id FROM workflow_offers WHERE run_id = ? AND status = 'open'")
      .all(run.id)
      .map((row) => readText(row, 'id'))
    endRun(
      scope,
      new TxEffects(workflowAttention(scope, issue.projectKey)),
      run.id,
      'dropped',
      'you started work yourself'
    )
    dropped.push({ runId: run.id, offerIds })
  }
  const held = reservationOf(scope.db, issue.uid, scope.now)
  if (held?.holder === 'workflow') {
    throw new IssuesError('conflict', 'A workflow is already working this issue', {
      reason: 'workflow_running',
      runId: held.holderRef
    })
  }
  if (held) {
    throw new IssuesError('conflict', heldStartMessage(scope, held.holderRef), {
      reason: 'start_in_progress'
    })
  }
  return dropped
}

function hasTable(scope: IssueWriteScope, name: string): boolean {
  return Boolean(
    scope.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  )
}

/** Names the start holding the issue, so one awaiting Check outcome isn't blamed on someone else. */
function heldStartMessage(scope: IssueWriteScope, reservationId: string): string {
  const agent = scope.db
    .prepare("SELECT 1 FROM agent_starts WHERE reservation = ? AND status = 'uncertain'")
    .get(reservationId)
  if (agent) {
    return "The last start of this issue isn't confirmed yet. Press Check outcome in Reviews, or release the issue there if no agent is running."
  }
  const intent = hasTable(scope, 'work_intents')
    ? scope.db
        .prepare(
          "SELECT expires_at, json_extract(payload, '$.selection.provider') AS provider FROM work_intents WHERE reservation = ? AND status = 'uncertain'"
        )
        .get(reservationId)
    : undefined
  if (intent) {
    const minutes = Math.ceil((Number(intent.expires_at) - scope.now) / 60_000)
    // a Pipeline run that already exists is not settled by its approval expiring.
    const later =
      intent.provider === 'quirky.pipelines'
        ? " If it still can't tell, check Agent sessions or stop the run in Pipelines."
        : minutes > 0
          ? ` If it still can't tell, press it again in ${minutes === 1 ? 'a minute' : `${minutes} minutes`}, once the start approval runs out.`
          : ''
    return `The last start of this issue isn't confirmed yet. Press Check outcome in Reviews.${later}`
  }
  return 'Someone else is starting work on this issue'
}

/**
 * Takes the issue's manual reservation before anything launches. Expired rows are replaced,
 * a live one refuses with `start_in_progress`, and an in-flight workflow run either gives way
 * or refuses (see `clearWayForManualStart`).
 */
export function reserveIssueStart(
  scope: IssueWriteScope,
  issue: IssueRecord,
  actor: IssueActor
): { reservationId: string; expiresAt: number; dropped: DroppedWorkflowRun[] } {
  const dropped = clearWayForManualStart(scope, issue)
  const reservationId = newId('rsv')
  const expiresAt = scope.now + MANUAL_RESERVATION_TTL_MS
  scope.db
    .prepare(
      `INSERT INTO issue_work_reservations (issue_uid, holder, holder_ref, actor_json, created_at, expires_at)
       VALUES (?, 'manual', ?, ?, ?, ?)
       ON CONFLICT(issue_uid) DO UPDATE SET holder = 'manual', holder_ref = excluded.holder_ref,
         actor_json = excluded.actor_json, created_at = excluded.created_at, expires_at = excluded.expires_at`
    )
    .run(issue.uid, reservationId, JSON.stringify(actor), scope.now, expiresAt)
  scope.touch(issue.projectKey)
  return { reservationId, expiresAt, dropped }
}

/** Gives a manual reservation back after a launch or a send failed; unknown ids are ignored. */
export function releaseIssueStart(scope: IssueWriteScope, reservationId: string): void {
  scope.db
    .prepare("DELETE FROM issue_work_reservations WHERE holder = 'manual' AND holder_ref = ?")
    .run(reservationId)
}

export function consumeReservation(
  scope: IssueWriteScope,
  issue: IssueRecord,
  reservationId: string
): void {
  const held = reservationOf(scope.db, issue.uid, scope.now)
  if (held?.holder !== 'manual' || held.holderRef !== reservationId) {
    throw new IssuesError('conflict', 'The start reservation is no longer valid', {
      reason: 'reservation_lost'
    })
  }
  releaseIssueStart(scope, reservationId)
}

/**
 * Picks the highest-priority, lowest-numbered todo issue that no open `blocks` relation holds
 * back and that nobody is starting or working through a workflow. Runs inside the caller's
 * immediate transaction, so concurrent claims serialize.
 */
export function claimNextReady(
  scope: IssueWriteScope,
  projectKey: string,
  actor: IssueActor
): IssueRecord | null {
  const rows = scope.db
    .prepare(
      `SELECT uid FROM issues i
       WHERE project_key = ? AND status = 'todo'
         AND NOT EXISTS(SELECT 1 FROM import_holds h WHERE h.issue_uid=i.uid AND h.resolved_at IS NULL)
         AND NOT EXISTS (
           SELECT 1 FROM relations r JOIN issues b ON b.uid = r.from_uid
           WHERE r.kind = 'blocks' AND r.to_uid = i.uid AND b.project_key = i.project_key AND b.status NOT IN ('done', 'canceled')
         )
         AND NOT EXISTS (
           SELECT 1 FROM issue_work_reservations w
           WHERE w.issue_uid = i.uid AND (w.expires_at IS NULL OR w.expires_at > ?)
         )
       ORDER BY ${PRIORITY_RANK_SQL}, number`
    )
    .all(projectKey, scope.now)
  for (const row of rows) {
    const issue = requireIssue(scope.db, readText(row, 'uid'))
    try {
      clearWayForManualStart(scope, issue)
    } catch (error) {
      if (error instanceof IssuesError && error.code === 'conflict') {
        continue
      }
      throw error
    }
    beginWork(scope, issue, actor, actor)
    if (actor.kind === 'agent' && sessionHasReference(actor.session)) {
      putLinkRow(scope, issue.uid, { kind: 'session', session: actor.session, label: actor.tool })
    }
    return requireIssue(scope.db, issue.uid)
  }
  return null
}

/** Renderer Start work: the launched agent becomes the worker, the clicking actor the recorder. */
export function startWorkOnIssue(
  scope: IssueWriteScope,
  issue: IssueRecord,
  input: IssueStartWorkInput,
  actor: IssueActor
): DroppedWorkflowRun[] {
  if (!input.agent) {
    throw new IssuesError('invalid_argument', 'An agent is required to start work')
  }
  if (input.ifRevision !== undefined && input.ifRevision !== issue.revision) {
    throw new IssuesError('conflict', 'Issue was changed by someone else', { current: issue })
  }
  let dropped: DroppedWorkflowRun[] = []
  if (input.reservationId) {
    consumeReservation(scope, issue, input.reservationId)
  } else {
    dropped = clearWayForManualStart(scope, issue)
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
  return dropped
}
