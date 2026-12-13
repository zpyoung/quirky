import type { IssueActor } from '../../../shared/issues/issue-types'
import type { WorkflowEventKind } from '../../../shared/issues/workflows/workflow-run-types'
import type { IssueWriteScope } from '../issue-store'
import { readText } from '../issues-row-mapping'
import { readWorkflow, workflowNameAt } from './workflow-definitions'
import { WORKFLOW_ACTOR, type TxEffects } from './workflow-engine-context'
import { addHold, isTerminalRunState, unlaunchedRuns } from './workflow-holds'
import {
  SLOT_STEP_STATES,
  insertEvent,
  listSteps,
  requireRun,
  setOfferStatus,
  updateRun,
  updateStep,
  type RunRow
} from './workflow-run-rows'
import { releaseWorkflowReservation } from './workflow-reservations'

export type RunEnd = 'done' | 'failed' | 'not_met' | 'dropped' | 'dismissed' | 'canceled'

const FAILURE_STREAK_LIMIT = 3

const END_EVENT: Record<RunEnd, WorkflowEventKind> = {
  done: 'run-done',
  failed: 'run-failed',
  not_met: 'run-done',
  dropped: 'dropped',
  dismissed: 'dismissed',
  canceled: 'canceled'
}

function endSentence(name: string, state: RunEnd, reason: string | null): string {
  const because = reason ? `: ${reason}` : ''
  switch (state) {
    case 'done':
      return `Workflow ${name} finished`
    case 'failed':
      return `Workflow ${name} failed${because}`
    case 'not_met':
      return `Workflow ${name} ended without meeting a wait${because}`
    case 'dropped':
      return `Workflow ${name} was dropped${because}`
    case 'dismissed':
      return `Workflow ${name} was dismissed${because}`
    case 'canceled':
      return `Workflow ${name} was canceled${because}`
  }
}

/**
 * Ends a run: records the state, clears its holds, ends its open offers, frees the issue
 * reservation and applies the failure streak. A step that is still launching or active keeps
 * its slot and, when the run was canceled, is detached so it moves no cursor.
 */
export function endRun(
  scope: IssueWriteScope,
  fx: TxEffects,
  runId: string,
  state: RunEnd,
  reason: string | null,
  actor: IssueActor = WORKFLOW_ACTOR
): void {
  const run = requireRun(scope.db, runId)
  if (isTerminalRunState(run.state)) {
    return
  }
  updateRun(scope, run, { state, state_reason: reason, ended_at: scope.now })
  scope.db.prepare('DELETE FROM workflow_run_holds WHERE run_id = ?').run(runId)
  for (const step of listSteps(scope.db, runId)) {
    if (state === 'canceled' && SLOT_STEP_STATES.includes(step.state)) {
      updateStep(scope, step, { detached: 1 })
    }
  }
  endOpenOffers(scope, fx, runId)
  releaseWorkflowReservation(scope, runId)
  const name = workflowNameAt(scope.db, run.workflowUid, run.workflowRev)
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId,
    workflowUid: run.workflowUid,
    stepId: run.cursorStepId,
    kind: END_EVENT[state],
    actor,
    summary: endSentence(name, state, reason),
    data: reason ? { reason } : undefined
  })
  applyFailureStreak(scope, fx, run, state)
}

/** Marks every open offer of the run `ended` and asks attention to drop its card. */
export function endOpenOffers(scope: IssueWriteScope, fx: TxEffects, runId: string): void {
  const rows = scope.db
    .prepare("SELECT id FROM workflow_offers WHERE run_id = ? AND status = 'open'")
    .all(runId)
  for (const row of rows) {
    const offerId = readText(row, 'id')
    setOfferStatus(scope, offerId, 'ended', null)
    fx.attention((port) => port.resolve({ kind: 'offer', offerId }, 'ended'))
  }
}

function applyFailureStreak(
  scope: IssueWriteScope,
  fx: TxEffects,
  run: RunRow,
  state: RunEnd
): void {
  if (state === 'done' || state === 'not_met') {
    scope.db
      .prepare('UPDATE workflows SET consecutive_failures = 0 WHERE uid = ?')
      .run(run.workflowUid)
    return
  }
  if (state !== 'failed') {
    return
  }
  scope.db
    .prepare('UPDATE workflows SET consecutive_failures = consecutive_failures + 1 WHERE uid = ?')
    .run(run.workflowUid)
  const workflow = readWorkflow(scope.db, run.workflowUid)
  if (
    !workflow ||
    workflow.consecutiveFailures < FAILURE_STREAK_LIMIT ||
    workflow.pausedReason !== null
  ) {
    return
  }
  scope.db
    .prepare("UPDATE workflows SET paused_reason = 'failures', updated_at = ? WHERE uid = ?")
    .run(scope.now, workflow.uid)
  const name = workflowNameAt(scope.db, run.workflowUid, run.workflowRev)
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: null,
    runId: null,
    workflowUid: workflow.uid,
    stepId: null,
    kind: 'workflow-paused',
    actor: WORKFLOW_ACTOR,
    summary: `Workflow ${name} paused after ${FAILURE_STREAK_LIMIT} failed runs`
  })
  for (const held of unlaunchedRuns(scope.db, workflow.uid)) {
    addHold(scope, held, 'workflow-paused', `Paused after ${FAILURE_STREAK_LIMIT} failures`)
  }
  fx.attention((port) =>
    port.notify({
      title: `${name} paused`,
      body: `Paused after ${FAILURE_STREAK_LIMIT} failed runs in a row. New matches are held until you turn it back on.`,
      to: ['desktop', 'mobile'],
      attentionKey: `workflow-paused:${workflow.uid}`
    })
  )
}
