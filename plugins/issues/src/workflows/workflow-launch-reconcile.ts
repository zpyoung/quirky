import { matchesWorkstream, workstreamReference } from './workflow-workstreams'
import { IssuesError } from '../issues-error'
import { isIssueClosed, type IssueActor } from '../issue-types'
import type { PinnedPlan, StepResource, WorkflowOrigin } from './workflow-run-types'
import type { IssueWriteScope } from '../issue-store'
import { beginWork } from '../issues-claim'
import { putLinkRow } from '../issues-relations'
import { loadIssue, readText, requireIssue } from '../issues-row-mapping'
import { readDefinition } from './workflow-definitions'
import {
  WORKFLOW_ACTOR,
  errorText,
  runOrigin,
  writeTx,
  type EngineContext,
  type TxEffects
} from './workflow-engine-context'
import { hasLaunched, isTerminalRunState, recomputeRunState } from './workflow-holds'
import type {
  FoundWork,
  LaunchResult,
  StartWorkLauncher,
  WorkflowRuntimePorts
} from './workflow-launch-ports'
import { reservationOf, releaseWorkflowReservation } from './workflow-reservations'
import {
  SLOT_STEP_STATES,
  attemptEnded,
  insertEvent,
  listSteps,
  readRun,
  readStep,
  requireRun,
  requireStep,
  updateRun,
  updateStep,
  type RunRow,
  type StepRow
} from './workflow-run-rows'
import { passCapGate, type GateDeps } from './workflow-start-gates'
import { recordStartWorkOutcome, recordWorkEnded } from './workflow-step-outcomes'

const UNCERTAIN_AFTER_MS = 10 * 60_000
const ACTION_LABEL: Record<PinnedPlan['action'], string> = {
  worktree_run: 'Worktree run',
  new_workstream: 'New workstream',
  feed_workstream: 'Feed workstream',
  hand_to_bot: 'Hand to bot'
}

export function launcherFor(
  ports: WorkflowRuntimePorts,
  action: PinnedPlan['action']
): StartWorkLauncher | null {
  switch (action) {
    case 'worktree_run':
      return ports.worktreeRun
    case 'new_workstream':
      return ports.newWorkstream
    case 'feed_workstream':
      return ports.feedWorkstream
    case 'hand_to_bot':
      return ports.handToBot
  }
}

function resourceId(resource: StepResource): string {
  switch (resource.kind) {
    case 'one-off':
    case 'workstream':
      return resource.workstreamId
    case 'todo':
      return 'workstreamId' in resource ? resource.workstreamId : resource.todoId
    case 'bot-item':
      return resource.itemId
  }
}

/**
 * Records a launch the engine now knows about: the step is active with its resource, and the
 * issue is claimed for the launched work, recorded by whoever approved it.
 */
export function acknowledgeLaunch(
  scope: IssueWriteScope,
  runId: string,
  stepId: string,
  resource: StepResource
): void {
  const step = requireStep(scope.db, runId, stepId)
  const run = requireRun(scope.db, runId)
  if (step.state === 'active' || step.state === 'done' || step.state === 'failed') {
    return
  }
  const result = { ...step.result }
  delete result.reconcilingSince
  updateStep(scope, step, {
    state: 'active',
    resource_json: JSON.stringify(resource),
    needs_attention: null,
    result_json: JSON.stringify(result)
  })
  scope.db
    .prepare(
      'UPDATE workflow_step_attempts SET resource_json = ? WHERE run_id = ? AND step_id = ? AND attempt = ?'
    )
    .run(JSON.stringify(resource), runId, stepId, step.attempt)
  const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId,
    workflowUid: run.workflowUid,
    stepId,
    kind: 'launched',
    actor: step.approvedBy ?? WORKFLOW_ACTOR,
    summary: `Workflow ${name} started ${resource.label}`,
    data: { resource }
  })
  if (isTerminalRunState(run.state) || step.detached) {
    return
  }
  recomputeRunState(scope, runId)
  claimForLaunch(scope, run, step, resource)
}

function claimForLaunch(
  scope: IssueWriteScope,
  run: RunRow,
  step: StepRow,
  resource: StepResource
): void {
  const issue = requireIssue(scope.db, run.issueUid)
  const plan = step.plan
  if (!plan || isIssueClosed(issue.status)) {
    return
  }
  const worktreeId = 'worktreeId' in resource ? resource.worktreeId : null
  const pipeline = plan.action === 'worktree_run' && !('worktreeId' in resource)
  const workstream = plan.action === 'new_workstream' || plan.action === 'feed_workstream'
  const branch = step.launchIntent?.branchName ?? null
  const worker: IssueActor = {
    kind: 'agent',
    tool: plan.orchestratorAgent ?? plan.botId ?? 'workflow',
    model: plan.orchestratorModel,
    session: pipeline || workstream ? {} : { agentSessionId: resourceId(resource) },
    ...(worktreeId ? { worktreeId } : {}),
    ...(branch ? { branch } : {})
  }
  beginWork(scope, issue, worker, step.approvedBy ?? WORKFLOW_ACTOR)
  if (pipeline) {
    // A label can change between polls. Only the provider identity belongs in a link.
    const { label: _label, ...reference } = resource
    putLinkRow(scope, issue.uid, {
      kind: 'external',
      provider: 'quirky.pipelines',
      reference: JSON.stringify(reference)
    })
  } else if (workstream) {
    putLinkRow(scope, issue.uid, {
      kind: 'external',
      provider: 'quirky.workstreams',
      reference: workstreamReference(resource)
    })
  } else if (worktreeId) {
    putLinkRow(scope, issue.uid, {
      kind: 'worktree',
      worktreeId,
      name: step.launchIntent?.worktreeName ?? worktreeId,
      ...(branch ? { branch } : {})
    })
  }
}

function acknowledge(ctx: EngineContext, run: RunRow, step: StepRow, resource: StepResource): void {
  writeTx(ctx, runOrigin(ctx.store.connection(), run, step.stepId), (scope) =>
    acknowledgeLaunch(scope, run.id, step.stepId, resource)
  )
}

function refuse(ctx: EngineContext, run: RunRow, step: StepRow, reason: string): void {
  writeTx(ctx, runOrigin(ctx.store.connection(), run, step.stepId), (scope, fx) => {
    recordStartWorkOutcome(scope, fx, run.id, step.stepId, { output: 'failed', reason })
    if (!hasLaunched(scope.db, run.id)) {
      releaseWorkflowReservation(scope, run.id)
    }
  })
}

/**
 * A refusal the engine makes itself, before it asks any launcher. A step that is already
 * reconciling has been through a launch whose effect is unknown, so it stays there and keeps
 * its slot and reservation; only a step that never tried to launch is known to have no effect.
 */
function refuseUnlessAttempted(
  ctx: EngineContext,
  run: RunRow,
  step: StepRow,
  reason: string
): void {
  if (step.state === 'reconciling' || step.result?.dispatchedAttempt === step.attempt) {
    markReconciling(ctx, run, step, reason)
    return
  }
  refuse(ctx, run, step, reason)
}

function markReconciling(ctx: EngineContext, run: RunRow, step: StepRow, reason: string): void {
  writeTx(ctx, runOrigin(ctx.store.connection(), run, step.stepId), (scope, fx) => {
    const current = requireStep(scope.db, run.id, step.stepId)
    if (current.state !== 'launching' && current.state !== 'reconciling') {
      return
    }
    const since = current.result?.reconcilingSince ?? scope.now
    const overdue = scope.now - since >= UNCERTAIN_AFTER_MS && current.needsAttention === null
    updateStep(scope, current, {
      state: 'reconciling',
      result_json: JSON.stringify({ ...current.result, reconcilingSince: since }),
      ...(overdue ? { needs_attention: 'launch-uncertain' as const } : {})
    })
    const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
    const event = {
      projectKey: run.projectKey,
      issueUid: run.issueUid,
      runId: run.id,
      workflowUid: run.workflowUid,
      stepId: step.stepId,
      actor: WORKFLOW_ACTOR
    }
    if (current.state !== 'reconciling') {
      insertEvent(scope, {
        ...event,
        kind: 'reconciling',
        summary: `Workflow ${name} could not confirm that ${step.stepId} started: ${reason}`
      })
    }
    if (overdue) {
      insertEvent(scope, {
        ...event,
        kind: 'needs-attention',
        summary: `Quirky can't tell whether ${step.stepId} of ${name} started`
      })
      fx.attention((port) =>
        port.notify({
          title: `${name} needs attention`,
          body: "Quirky can't tell whether this started. Open the workflow run.",
          to: ['desktop', 'mobile'],
          attentionKey: `launch-uncertain:${run.id}:${step.stepId}`
        })
      )
    }
    recomputeRunState(scope, run.id)
  })
}

function runHasEnded(ctx: EngineContext, runId: string): boolean {
  const current = readRun(ctx.store.connection(), runId)
  return current === null || isTerminalRunState(current.state)
}

async function findWork(launcher: StartWorkLauncher, stepKey: string): Promise<FoundWork> {
  try {
    return await launcher.find(stepKey)
  } catch (error) {
    return { state: 'unknown', reason: errorText(error) }
  }
}

/**
 * Brings a `launching` or `reconciling` step to a definite state: look first, then create only
 * when nothing carries the step key. A thrown launch leaves the step `reconciling` with its
 * slot; only a typed refusal fails it. The same call serves a first launch, a restart and a Retry.
 */
export async function reconcileAndLaunch(
  ctx: EngineContext,
  runId: string,
  stepId: string
): Promise<void> {
  const db = ctx.store.connection()
  const ports = ctx.ports()
  const run = readRun(db, runId)
  const step = readStep(db, runId, stepId)
  if (!ports || !run || !step || (step.state !== 'launching' && step.state !== 'reconciling')) {
    return
  }
  const { plan, launchIntent } = step
  if (!plan || !launchIntent) {
    ctx.log(`step ${runId}/${stepId} has no plan or launch intent`)
    return
  }
  const launcher = launcherFor(ports, plan.action)
  if (!launcher) {
    const reason =
      plan.action === 'hand_to_bot'
        ? "Bots don't run on this host"
        : `${ACTION_LABEL[plan.action]} isn't available on this host`
    refuseUnlessAttempted(ctx, run, step, reason)
    return
  }
  const issue = loadIssue(db, run.issueUid)
  if (!issue) {
    refuseUnlessAttempted(ctx, run, step, 'the issue was deleted')
    return
  }
  const stepKey = `${runId}/${stepId}`
  const origin: WorkflowOrigin = {
    stepKey,
    attempt: step.attempt,
    lineage: runOrigin(db, run, stepId).lineage
  }
  const settle = async (
    call: () => Promise<LaunchResult>,
    previous?: StepResource
  ): Promise<void> => {
    let result: LaunchResult
    try {
      result = await call()
      if (result.status === 'started' && !matchesWorkstream(plan, result.resource, previous)) {
        markReconciling(ctx, run, step, 'Workstream receipt does not match the approved action')
        return
      }
    } catch (error) {
      markReconciling(ctx, run, step, errorText(error))
      return
    }
    if (result.status === 'started') {
      acknowledge(ctx, run, step, result.resource)
    } else {
      refuse(ctx, run, step, result.reason)
    }
  }
  const found = await findWork(launcher, stepKey)
  if (
    'resource' in found &&
    (!matchesWorkstream(plan, found.resource) ||
      (found.attempt !== step.attempt &&
        !(found.state === 'ended' && found.attempt < step.attempt)))
  ) {
    markReconciling(ctx, run, step, 'Work receipt does not match the approved action and attempt')
    return
  }
  if (found.state === 'none' || (found.state === 'ended' && found.attempt < step.attempt)) {
    const { recover } = launcher
    if (recover && step.result?.dispatchedAttempt === step.attempt) {
      await settle(() => recover(origin, plan))
      return
    }
    if (runHasEnded(ctx, runId)) {
      refuse(ctx, run, step, 'the run ended before its work launched')
      return
    }
    if (recover) {
      // Commit before sending. A crash on either side of the call must consult the
      // original operation, even if no step receipt exists after restart.
      const reserved = writeTx(ctx, runOrigin(db, run, stepId), (scope) => {
        const current = requireStep(scope.db, runId, stepId)
        if (
          current.attempt !== step.attempt ||
          current.state !== step.state ||
          current.result?.dispatchedAttempt === step.attempt ||
          isTerminalRunState(requireRun(scope.db, runId).state)
        ) {
          return false
        }
        updateStep(scope, current, {
          result_json: JSON.stringify({ ...current.result, dispatchedAttempt: step.attempt })
        })
        return true
      })
      if (!reserved) {
        return
      }
    }
    await settle(() => launcher.launch(plan, origin, issue, launchIntent))
    return
  }
  switch (found.state) {
    case 'incomplete':
      await settle(() => launcher.resume(found.resource, plan, origin), found.resource)
      return
    case 'live':
      acknowledge(ctx, run, step, found.resource)
      return
    case 'ended': {
      const { status, resource } = found
      if (status.state === 'running') {
        acknowledge(ctx, run, step, resource)
      } else {
        writeTx(ctx, runOrigin(db, run, stepId), (scope, fx) => {
          acknowledgeLaunch(scope, runId, stepId, resource)
          recordWorkEnded(scope, fx, runId, stepId, resource, status)
        })
      }
      return
    }
    case 'unknown':
      markReconciling(ctx, run, step, found.reason)
  }
}

/** Reconciles every step in the given states; returns how many it looked at. */
export async function reconcileSteps(
  ctx: EngineContext,
  states: ('launching' | 'reconciling')[]
): Promise<number> {
  const rows = ctx.store
    .connection()
    .prepare(
      `SELECT run_id, step_id FROM workflow_steps
       WHERE run_id IN (SELECT id FROM workflow_runs WHERE project_permitted(project_key)) AND state IN (SELECT value FROM json_each(?)) ORDER BY entered_at, rowid`
    )
    .all(JSON.stringify(states))
  let handled = 0
  for (const row of rows) {
    const runId = readText(row, 'run_id')
    const stepId = readText(row, 'step_id')
    try {
      await reconcileAndLaunch(ctx, runId, stepId)
      handled += 1
    } catch (error) {
      ctx.log(`could not reconcile ${runId}/${stepId}`, error)
    }
  }
  return handled
}

/**
 * The Retry transition, in the caller's transaction: requires a failed run whose step's work
 * is recorded as ended, and no other claim on the issue. Raises the step's attempt, clears the
 * failure, and sends a start-work step through the cap gate without asking for approval again.
 * Any later steps the run took are discarded, because the run walks them afresh.
 */
export function reenterForRetry(
  scope: IssueWriteScope,
  fx: TxEffects,
  runId: string,
  requestedStepId: string | undefined,
  deps: GateDeps,
  actor: IssueActor
): string {
  const run = requireRun(scope.db, runId)
  const stepId = requestedStepId ?? run.failure?.stepId
  if (run.state !== 'failed' || !stepId) {
    throw new IssuesError('conflict', 'Only a failed run can be retried', { reason: 'not_failed' })
  }
  const step = requireStep(scope.db, runId, stepId)
  const steps = listSteps(scope.db, runId)
  const later = steps.slice(steps.findIndex((candidate) => candidate.stepId === stepId) + 1)
  const stillRunning = [step, ...later].some((candidate) =>
    SLOT_STEP_STATES.includes(candidate.state)
  )
  if (stillRunning || !attemptEnded(scope.db, step)) {
    throw new IssuesError('conflict', 'The work for this step has not ended yet', {
      reason: 'work_not_ended'
    })
  }
  const claimedElsewhere = scope.db
    .prepare(
      `SELECT 1 AS present FROM workflow_runs
       WHERE issue_uid = ? AND claiming = 1 AND id != ? AND state IN ('held', 'advancing', 'pending', 'queued', 'launching', 'active', 'waiting')`
    )
    .get(run.issueUid, runId)
  if (run.claiming && (claimedElsewhere || reservationOf(scope.db, run.issueUid, scope.now))) {
    throw new IssuesError('conflict', 'Another workflow or a manual start now holds this issue', {
      reason: 'issue_claimed'
    })
  }
  for (const stale of later) {
    scope.db
      .prepare('DELETE FROM workflow_steps WHERE run_id = ? AND step_id = ?')
      .run(runId, stale.stepId)
  }
  const attempt = step.attempt + 1
  scope.db
    .prepare(
      'INSERT INTO workflow_step_attempts (run_id, step_id, attempt, started_at) VALUES (?, ?, ?, ?)'
    )
    .run(runId, stepId, attempt, scope.now)
  const isStartWork = step.plan !== null
  if (isStartWork) {
    updateStep(scope, step, {
      attempt,
      state: 'queued',
      output: null,
      output_reason: null,
      result_json: null,
      resource_json: null,
      needs_attention: null,
      queued_at: scope.now,
      ended_at: null
    })
  } else {
    scope.db
      .prepare('DELETE FROM workflow_steps WHERE run_id = ? AND step_id = ?')
      .run(runId, stepId)
  }
  updateRun(scope, run, {
    state: 'advancing',
    state_reason: null,
    failure_json: null,
    cursor_step_id: stepId,
    ended_at: null
  })
  const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId,
    workflowUid: run.workflowUid,
    stepId,
    kind: 'retried',
    actor,
    summary: `Workflow ${name} was retried from ${stepId}`
  })
  if (isStartWork) {
    recomputeRunState(scope, runId)
    passCapGate(scope, fx, runId, stepId, deps)
  }
  return stepId
}
