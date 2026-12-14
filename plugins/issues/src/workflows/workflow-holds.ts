import type { DatabaseSync } from 'node:sqlite'
import type { IssueActor } from '../issue-types'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowHoldReason,
  type WorkflowRunState
} from './workflow-run-types'
import type { IssueWriteScope } from '../issue-store'
import { readText } from '../issues-row-mapping'
import { workflowNameAt } from './workflow-definitions'
import { WORKFLOW_ACTOR } from './workflow-engine-context'
import {
  START_WORK_KINDS,
  insertEvent,
  listHolds,
  openOffer,
  readStep,
  requireRun,
  runFromRow,
  updateRun,
  type RunRow
} from './workflow-run-rows'

const TERMINAL_STATES: readonly WorkflowRunState[] = [
  'review',
  'done',
  'failed',
  'not_met',
  'dropped',
  'dismissed',
  'canceled'
]

export function isTerminalRunState(state: WorkflowRunState): boolean {
  return TERMINAL_STATES.includes(state)
}

/** What the run's state is when no hold applies: it mirrors the cursor step. */
function stateFromCursor(db: DatabaseSync, run: RunRow): WorkflowRunState {
  const step = run.cursorStepId ? readStep(db, run.id, run.cursorStepId) : null
  if (!step) {
    return 'advancing'
  }
  switch (step.state) {
    case 'review':
      return 'review'
    case 'approval':
      return 'pending'
    case 'queued':
      return 'queued'
    case 'launching':
    case 'reconciling':
      return 'launching'
    case 'active':
      return 'active'
    case 'waiting':
      return openOffer(db, run.id, step.stepId) ? 'pending' : 'waiting'
    case 'done':
    case 'failed':
      return 'advancing'
  }
}

/**
 * Rewrites the run's state from its holds and cursor step. A run is `held` exactly while it has
 * a hold row, and leaves `held` only when none remain.
 */
export function recomputeRunState(scope: IssueWriteScope, runId: string): WorkflowRunState {
  const run = requireRun(scope.db, runId)
  if (isTerminalRunState(run.state)) {
    return run.state
  }
  const state: WorkflowRunState =
    listHolds(scope.db, runId).length > 0 ? 'held' : stateFromCursor(scope.db, run)
  if (state !== run.state) {
    updateRun(scope, run, { state })
  }
  return state
}

/** Adds a hold the run does not already have; returns whether it was new. */
export function addHold(
  scope: IssueWriteScope,
  run: RunRow,
  reason: WorkflowHoldReason,
  detail: string,
  actor: IssueActor = WORKFLOW_ACTOR
): boolean {
  const result = scope.db
    .prepare(
      'INSERT OR IGNORE INTO workflow_run_holds (run_id, reason, detail, created_at) VALUES (?, ?, ?, ?)'
    )
    .run(run.id, reason, detail, scope.now)
  if (Number(result.changes) === 0) {
    return false
  }
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId: run.id,
    workflowUid: run.workflowUid,
    stepId: run.cursorStepId,
    kind: 'held',
    actor,
    summary: `Workflow ${workflowNameAt(scope.db, run.workflowUid, run.workflowRev)} is held: ${detail}`,
    data: { reason }
  })
  recomputeRunState(scope, run.id)
  return true
}

/** Removes one hold and re-evaluates the rest; returns whether the hold existed. */
export function clearHold(
  scope: IssueWriteScope,
  run: RunRow,
  reason: WorkflowHoldReason,
  actor: IssueActor,
  summary: string
): boolean {
  const result = scope.db
    .prepare('DELETE FROM workflow_run_holds WHERE run_id = ? AND reason = ?')
    .run(run.id, reason)
  if (Number(result.changes) === 0) {
    return false
  }
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId: run.id,
    workflowUid: run.workflowUid,
    stepId: run.cursorStepId,
    kind: 'released',
    actor,
    summary,
    data: { reason }
  })
  recomputeRunState(scope, run.id)
  return true
}

/** Whether a start-work step of the run has begun launching or has launched. */
export function hasLaunched(db: DatabaseSync, runId: string): boolean {
  const kinds = JSON.stringify(START_WORK_KINDS)
  const row = db
    .prepare(
      `SELECT 1 AS present FROM workflow_steps
       WHERE run_id = ? AND kind IN (SELECT value FROM json_each(?))
         AND (state IN ('launching', 'reconciling', 'active') OR resource_json IS NOT NULL)
       LIMIT 1`
    )
    .get(runId, kinds)
  return row !== undefined
}

/** Whether any attempt of any step of the run ever launched work, even if a Retry cleared it since. */
export function hasEverLaunched(db: DatabaseSync, runId: string): boolean {
  const row = db
    .prepare(
      'SELECT 1 AS present FROM workflow_step_attempts WHERE run_id = ? AND resource_json IS NOT NULL LIMIT 1'
    )
    .get(runId)
  return row !== undefined
}

/** In-flight runs of a workflow that have not launched work, which a pause may still hold. */
export function unlaunchedRuns(db: DatabaseSync, workflowUid: string): RunRow[] {
  return db
    .prepare(
      `SELECT * FROM workflow_runs WHERE workflow_uid = ?
         AND state IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`
    )
    .all(workflowUid, JSON.stringify(WORKFLOW_IN_FLIGHT_RUN_STATES))
    .map(runFromRow)
    .filter((run) => !hasLaunched(db, run.id))
}

export function runIdsHolding(db: DatabaseSync, reason: WorkflowHoldReason): string[] {
  return db
    .prepare(
      "SELECT run_id FROM workflow_run_holds WHERE run_id IN (SELECT id FROM workflow_runs WHERE project_permitted(project_key) AND state = 'held') AND reason = ? ORDER BY created_at, rowid"
    )
    .all(reason)
    .map((row) => readText(row, 'run_id'))
}
