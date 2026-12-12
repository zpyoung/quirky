import type { IssueActor } from '../../../shared/issues/issue-types'
import type {
  StepResource,
  WorkflowStepOutput
} from '../../../shared/issues/workflows/workflow-run-types'
import {
  WORKFLOW_END_STEP,
  type StepRef,
  type WorkflowStep
} from '../../../shared/issues/workflows/workflow-types'
import type { IssueWriteScope } from '../issue-store'
import { readDefinition } from './workflow-definitions'
import { WORKFLOW_ACTOR, type TxEffects } from './workflow-engine-context'
import { isTerminalRunState, recomputeRunState } from './workflow-holds'
import type { WorkStatus } from './workflow-launch-ports'
import { endRun } from './workflow-run-finish'
import {
  endAttempt,
  insertEvent,
  requireRun,
  requireStep,
  updateRun,
  updateStep
} from './workflow-run-rows'
import type { StepResult } from './workflow-row-schemas'

export type StartWorkOutcome =
  | { output: 'done'; prUrl: string | null }
  | { output: 'failed'; reason: string }

function targetFor(step: WorkflowStep, output: WorkflowStepOutput): StepRef | undefined {
  switch (step.type) {
    case 'condition':
      return output === 'yes' ? step.yes : step.no
    case 'action':
      return output === 'failed' ? step.failed : step.done
    case 'wait':
      return output === 'not_met' ? step.notMet : step.met
    case 'issue_action':
      return output === 'failed' ? step.failed : step.next
    case 'notify':
      return step.next
  }
}

/**
 * Moves a run along one output of a step: to the next step, or to its end. A `failed` output
 * records the failure whether or not a failed path exists, and an end reached afterwards still
 * ends the run failed.
 */
export function takeOutput(
  scope: IssueWriteScope,
  fx: TxEffects,
  runId: string,
  stepId: string,
  output: WorkflowStepOutput,
  reason: string | null,
  actor: IssueActor = WORKFLOW_ACTOR
): void {
  let run = requireRun(scope.db, runId)
  if (isTerminalRunState(run.state)) {
    return
  }
  if (output === 'failed' && run.failure === null) {
    const failure = { stepId, reason: reason ?? 'failed' }
    updateRun(scope, run, { failure_json: JSON.stringify(failure) })
    run = { ...run, failure }
  }
  const step = readDefinition(scope.db, run.workflowUid, run.workflowRev).steps[stepId]
  const target = step ? targetFor(step, output) : undefined
  if (target === undefined) {
    if (output === 'failed') {
      endRun(scope, fx, runId, 'failed', run.failure?.reason ?? reason, actor)
    } else {
      endRun(scope, fx, runId, output === 'not_met' ? 'not_met' : 'done', reason, actor)
    }
    return
  }
  if (target === WORKFLOW_END_STEP) {
    if (run.failure) {
      endRun(scope, fx, runId, 'failed', run.failure.reason, actor)
    } else {
      endRun(scope, fx, runId, 'done', null, actor)
    }
    return
  }
  updateRun(scope, run, { cursor_step_id: target })
  recomputeRunState(scope, runId)
}

/**
 * Records how a start-work step ended and, unless its run was canceled, moves the run on. The
 * slot is freed by the step leaving `launching`, `reconciling` and `active`.
 */
export function recordStartWorkOutcome(
  scope: IssueWriteScope,
  fx: TxEffects,
  runId: string,
  stepId: string,
  outcome: StartWorkOutcome
): void {
  const step = requireStep(scope.db, runId, stepId)
  if (step.state === 'done' || step.state === 'failed') {
    return
  }
  const run = requireRun(scope.db, runId)
  const failed = outcome.output === 'failed'
  const reason = outcome.output === 'failed' ? outcome.reason : null
  const result: StepResult = {
    ...step.result,
    ...(outcome.output === 'done' && outcome.prUrl ? { prUrl: outcome.prUrl } : {}),
    ...(outcome.output === 'failed' ? { error: outcome.reason } : {})
  }
  updateStep(scope, step, {
    state: failed ? 'failed' : 'done',
    output: outcome.output,
    output_reason: reason,
    needs_attention: null,
    result_json: JSON.stringify(result),
    ended_at: scope.now
  })
  endAttempt(scope, step, outcome.output, reason, null)
  const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId,
    workflowUid: run.workflowUid,
    stepId,
    kind: failed ? 'step-failed' : 'step-done',
    actor: WORKFLOW_ACTOR,
    summary: failed
      ? `Workflow ${name}: ${stepId} failed: ${reason}`
      : `Workflow ${name}: ${stepId} finished`
  })
  if (!step.detached) {
    takeOutput(scope, fx, runId, stepId, outcome.output, reason)
  }
}

/**
 * Records the end of a launched step's work: a finished status takes `done` with its PR,
 * anything else takes `failed`. A resource the engine had not yet recorded is stored first.
 */
export function recordWorkEnded(
  scope: IssueWriteScope,
  fx: TxEffects,
  runId: string,
  stepId: string,
  resource: StepResource | null,
  status: Exclude<WorkStatus, { state: 'running' }>
): void {
  if (resource) {
    updateStep(scope, { runId, stepId }, { resource_json: JSON.stringify(resource) })
  }
  switch (status.state) {
    case 'done':
      recordStartWorkOutcome(scope, fx, runId, stepId, { output: 'done', prUrl: status.prUrl })
      return
    case 'failed':
      recordStartWorkOutcome(scope, fx, runId, stepId, { output: 'failed', reason: status.reason })
      return
    case 'gone':
      recordStartWorkOutcome(scope, fx, runId, stepId, {
        output: 'failed',
        reason: 'the work is gone'
      })
  }
}
