import type { DatabaseSync } from 'node:sqlite'
import type { IssueActor } from '../issue-types'
import type { PinnedPlan } from './workflow-run-types'
import { isStartWorkStep, type StartWorkStep, type WorkflowDefinition } from './workflow-types'
import { readIssueMatchFacts, type IssueWriteScope } from '../issue-store'
import { readProject } from '../issues-projects'
import { readNumber, readText, requireIssue } from '../issues-row-mapping'
import { readDefinition } from './workflow-definitions'
import {
  WORKFLOW_ACTOR,
  hostMaxActive,
  isPaused,
  newId,
  runOrigin,
  sha256,
  writeTx,
  type EngineContext,
  type TxEffects
} from './workflow-engine-context'
import { addHold, hasEverLaunched, isTerminalRunState, recomputeRunState } from './workflow-holds'
import type { LaunchIntent } from './workflow-launch-ports'
import { isPlanFailure, pinPrepared, preparePlan, type PreparedPlan } from './workflow-plan'
import { endRun } from './workflow-run-finish'
import { recheckFailure } from './workflow-run-recheck'
import {
  SLOT_STEP_KINDS,
  SLOT_STEP_STATES,
  START_WORK_KINDS,
  insertEvent,
  insertOffer,
  insertStep,
  listHolds,
  openOffer,
  readRun,
  readStep,
  requireRun,
  requireStep,
  setOfferStatus,
  updateStep,
  type RunRow,
  type StepRow
} from './workflow-run-rows'
import { reservationOf, takeWorkflowReservation } from './workflow-reservations'
import { recordStartWorkOutcome } from './workflow-step-outcomes'

export type GateOutcome = 'launching' | 'queued' | 'dropped'

/** What the cap gate needs from the host and cannot read from the database. */
export type GateDeps = { branchPrefix: string }

const BRANCH_SUFFIX_LENGTH = 10
const YOU_STARTED = 'you started work yourself'

export function gateDeps(ctx: EngineContext): GateDeps {
  return { branchPrefix: ctx.ports()?.planning.branchPrefix() ?? 'quirky' }
}

function slotCount(
  db: DatabaseSync,
  filter: { workflowUid?: string; workspaceKey?: string }
): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE counts_toward_capacity(r.project_key) AND s.state IN (SELECT value FROM json_each(?)) AND s.kind IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR r.workflow_uid = ?)
         AND (? IS NULL OR (s.kind = 'worktree_run' AND json_extract(s.plan_json, '$.workspaceKey') = ?))`
    )
    .get(
      JSON.stringify(SLOT_STEP_STATES),
      JSON.stringify(SLOT_STEP_KINDS),
      filter.workflowUid ?? null,
      filter.workflowUid ?? null,
      filter.workspaceKey ?? null,
      filter.workspaceKey ?? null
    )
  return row ? readNumber(row, 'total') : 0
}

function hasRoom(
  db: DatabaseSync,
  run: RunRow,
  def: WorkflowDefinition,
  plan: PinnedPlan
): boolean {
  if (slotCount(db, { workflowUid: run.workflowUid }) >= def.maxActive) {
    return false
  }
  if (slotCount(db, {}) >= hostMaxActive(db)) {
    return false
  }
  return !plan.workspaceKey || slotCount(db, { workspaceKey: plan.workspaceKey }) < 1
}

function isFirstStartWork(db: DatabaseSync, runId: string, stepId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS present FROM workflow_steps
       WHERE run_id = ? AND step_id != ? AND kind IN (SELECT value FROM json_each(?)) LIMIT 1`
    )
    .get(runId, stepId, JSON.stringify(START_WORK_KINDS))
  return row === undefined
}

function buildIntent(
  scope: IssueWriteScope,
  run: RunRow,
  step: StepRow,
  plan: PinnedPlan,
  deps: GateDeps
): LaunchIntent {
  const issue = requireIssue(scope.db, run.issueUid)
  const suffix = sha256(`${run.id}/${step.stepId}`).slice(0, BRANCH_SUFFIX_LENGTH)
  const name = `${issue.id.toLowerCase()}-${suffix}`
  const hasBranch = plan.action === 'worktree_run' && plan.repoId !== null
  return {
    worktreeName: hasBranch ? name : null,
    branchName: hasBranch ? `${deps.branchPrefix}/${name}` : null,
    title: `${issue.id} ${issue.title}`
  }
}

function markQueued(scope: IssueWriteScope, run: RunRow, step: StepRow): 'queued' {
  const firstTime = step.queuedAt === null
  if (firstTime || step.state !== 'queued') {
    updateStep(scope, step, { state: 'queued', queued_at: step.queuedAt ?? scope.now })
  }
  if (firstTime) {
    insertEvent(scope, {
      projectKey: run.projectKey,
      issueUid: run.issueUid,
      runId: run.id,
      workflowUid: run.workflowUid,
      stepId: step.stepId,
      kind: 'queued',
      actor: WORKFLOW_ACTOR,
      summary: `Workflow ${readDefinition(scope.db, run.workflowUid, run.workflowRev).name} is queued for a free slot`
    })
  }
  recomputeRunState(scope, run.id)
  return 'queued'
}

function dropForManualStart(scope: IssueWriteScope, fx: TxEffects, runId: string): 'dropped' {
  endRun(scope, fx, runId, 'dropped', YOU_STARTED)
  return 'dropped'
}

/**
 * Gate 2 and what follows it, in one transaction: with room, the re-check, the issue work
 * reservation and the launch intent move the step to `launching`; without room the step waits
 * in `queued`. The global pause holds the run and leaves the step queued.
 */
export function passCapGate(
  scope: IssueWriteScope,
  fx: TxEffects,
  runId: string,
  stepId: string,
  deps: GateDeps
): GateOutcome {
  const run = requireRun(scope.db, runId)
  if (isTerminalRunState(run.state)) {
    return 'dropped'
  }
  const step = requireStep(scope.db, runId, stepId)
  const plan = step.plan
  if (!plan) {
    throw new Error(`Step ${stepId} of run ${runId} has no pinned plan`)
  }
  if (
    listHolds(scope.db, runId).length > 0 ||
    reservationOf(scope.db, run.issueUid, scope.now)?.holder === 'review'
  ) {
    return markQueued(scope, run, step)
  }
  if (isPaused(scope.db)) {
    addHold(scope, run, 'paused', 'Issue automation is paused')
    return markQueued(scope, run, step)
  }
  const def = readDefinition(scope.db, run.workflowUid, run.workflowRev)
  if (plan.action !== 'feed_workstream' && !hasRoom(scope.db, run, def, plan)) {
    return markQueued(scope, run, step)
  }
  if (step.attempt === 1 && isFirstStartWork(scope.db, runId, stepId)) {
    const reason = recheckFailure(scope, run, 'queued')
    if (reason) {
      endRun(scope, fx, runId, 'dropped', reason)
      return 'dropped'
    }
  }
  if (run.claiming) {
    const facts = readIssueMatchFacts(scope.db, run.issueUid)
    const takenByOther =
      !hasEverLaunched(scope.db, runId) &&
      facts?.status === 'in_progress' &&
      facts.workedByKind !== null
    if (takenByOther || !takeWorkflowReservation(scope, run.issueUid, runId, WORKFLOW_ACTOR)) {
      return dropForManualStart(scope, fx, runId)
    }
  }
  updateStep(scope, step, {
    state: 'launching',
    queued_at: null,
    launch_intent_json: JSON.stringify(
      step.launchIntent ?? buildIntent(scope, run, step, plan, deps)
    )
  })
  recomputeRunState(scope, runId)
  return 'launching'
}

function approvalMode(def: WorkflowDefinition, step: StartWorkStep): 'ask' | 'auto' {
  return step.action === 'feed_workstream' ? 'ask' : (step.approval ?? def.approval)
}

function raiseOffer(
  scope: IssueWriteScope,
  fx: TxEffects,
  run: RunRow,
  step: StartWorkStep,
  plan: PinnedPlan,
  replaces: string | null
): void {
  const offerId = newId('wfo')
  const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
  const stepId = run.cursorStepId ?? ''
  if (replaces === null) {
    insertStep(scope, { runId: run.id, stepId, kind: step.action, state: 'approval', offerId })
  } else {
    setOfferStatus(scope, replaces, 'superseded', null)
    updateStep(scope, { runId: run.id, stepId }, { offer_id: offerId })
    fx.attention((port) => port.resolve({ kind: 'offer', offerId: replaces }, 'superseded'))
  }
  insertOffer(scope, {
    id: offerId,
    runId: run.id,
    stepId,
    kind: 'start-work',
    workflowRev: run.workflowRev,
    plan
  })
  recomputeRunState(scope, run.id)
  const issue = requireIssue(scope.db, run.issueUid)
  const projectLabel = readProject(scope.db, run.projectKey)?.prefix ?? run.projectKey
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId: run.id,
    workflowUid: run.workflowUid,
    stepId,
    kind: replaces === null ? 'approval-requested' : 'offer-superseded',
    actor: WORKFLOW_ACTOR,
    summary:
      replaces === null
        ? `Workflow ${name} is waiting for approval: ${plan.summary}`
        : `Workflow ${name} changed its plan: ${plan.summary}`
  })
  fx.attention((port) =>
    port.request({
      subject: { kind: 'offer', offerId },
      title: plan.summary,
      text: `Workflow "${name}" wants to start work on ${issue.id}: ${plan.summary}`,
      projectLabel,
      issueId: issue.id
    })
  )
}

function runIsLive(scope: IssueWriteScope, runId: string): boolean {
  const run = readRun(scope.db, runId)
  return run !== null && !isTerminalRunState(run.state)
}

function enterApproved(
  scope: IssueWriteScope,
  fx: TxEffects,
  run: RunRow,
  step: StartWorkStep,
  plan: PinnedPlan,
  approvedBy: IssueActor | null,
  deps: GateDeps
): void {
  const stepId = run.cursorStepId ?? ''
  insertStep(scope, {
    runId: run.id,
    stepId,
    kind: step.action,
    state: 'queued',
    plan,
    approvedBy,
    approvedAt: scope.now
  })
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId: run.id,
    workflowUid: run.workflowUid,
    stepId,
    kind: 'approved',
    actor: approvedBy ?? WORKFLOW_ACTOR,
    summary: `Approved${approvedBy ? '' : ' automatically'}: ${plan.summary}`
  })
  passCapGate(scope, fx, run.id, stepId, deps)
}

/**
 * Gate 1 for a run whose cursor is a start-work step it has not entered. Prepares the plan
 * outside any transaction, then pins it in one: an offer for `ask`, or the pinned plan and the
 * cap gate for `auto` and for a manual run's pre-approved step. Returns whether anything moved.
 */
export async function enterStartWork(ctx: EngineContext, runId: string): Promise<boolean> {
  const db = ctx.store.connection()
  const run = readRun(db, runId)
  const stepId = run?.cursorStepId
  if (!run || run.state !== 'advancing' || !stepId || readStep(db, runId, stepId)) {
    return false
  }
  const def = readDefinition(db, run.workflowUid, run.workflowRev)
  const step = def.steps[stepId]
  if (!step || !isStartWorkStep(step)) {
    return false
  }
  const origin = runOrigin(db, run, stepId)
  const deps = gateDeps(ctx)
  if (run.preapprovedStepId === stepId && run.preapprovedPlan) {
    const plan = run.preapprovedPlan
    return writeTx(ctx, origin, (scope, fx) => {
      if (!runIsLive(scope, runId)) {
        return false
      }
      enterApproved(scope, fx, run, step, plan, run.startedBy, deps)
      return true
    })
  }
  const prepared = await preparePlan(ctx, {
    issueUid: run.issueUid,
    workflowUid: run.workflowUid,
    workflowRev: run.workflowRev,
    stepId,
    runId
  })
  if (isPlanFailure(prepared.plan)) {
    const { reason } = prepared.plan
    return writeTx(ctx, origin, (scope, fx) => {
      if (!runIsLive(scope, runId)) {
        return false
      }
      insertStep(scope, { runId, stepId, kind: step.action, state: 'queued' })
      recordStartWorkOutcome(scope, fx, runId, stepId, { output: 'failed', reason })
      return true
    })
  }
  const mode = approvalMode(def, step)
  const result = writeTx(ctx, origin, (scope, fx) =>
    pinPrepared(scope, prepared, (pinScope, plan) => {
      if (mode === 'ask') {
        raiseOffer(pinScope, fx, run, step, plan, null)
      } else {
        enterApproved(pinScope, fx, run, step, plan, null, deps)
      }
    })
  )
  return result === 'pinned'
}

/**
 * Takes queued steps in `queued_at` order and launches each one that fits both caps. Held
 * runs wait. Returns how many steps moved to `launching`.
 */
export function drainQueue(ctx: EngineContext): number {
  const db = ctx.store.connection()
  const rows = db
    .prepare(
      `SELECT s.run_id, s.step_id FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE project_permitted(r.project_key) AND s.state = 'queued' AND r.state = 'queued' ORDER BY s.queued_at, s.rowid`
    )
    .all()
  const deps = gateDeps(ctx)
  let launching = 0
  for (const row of rows) {
    const runId = readText(row, 'run_id')
    const stepId = readText(row, 'step_id')
    const run = readRun(db, runId)
    if (!run || run.state !== 'queued') {
      continue
    }
    try {
      const outcome = writeTx(ctx, runOrigin(db, run, stepId), (scope, fx) =>
        passCapGate(scope, fx, runId, stepId, deps)
      )
      launching += outcome === 'launching' ? 1 : 0
    } catch (error) {
      ctx.log(`could not drain queued step ${runId}/${stepId}`, error)
    }
  }
  return launching
}

/**
 * Re-resolves the plan of every step waiting for approval. A plan whose hash changed
 * supersedes its offer with a new one, which needs its own approval.
 */
export async function reresolveOffers(ctx: EngineContext): Promise<void> {
  const db = ctx.store.connection()
  const rows = db
    .prepare(
      `SELECT s.run_id, s.step_id FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE project_permitted(r.project_key) AND s.state = 'approval' AND r.state IN ('pending', 'held')`
    )
    .all()
  for (const row of rows) {
    const runId = readText(row, 'run_id')
    const stepId = readText(row, 'step_id')
    const run = readRun(db, runId)
    const offer = openOffer(db, runId, stepId)
    const step = run
      ? readDefinition(db, run.workflowUid, run.workflowRev).steps[stepId]
      : undefined
    if (!run || !offer || !step || !isStartWorkStep(step)) {
      continue
    }
    try {
      const prepared: PreparedPlan = await preparePlan(ctx, {
        issueUid: run.issueUid,
        workflowUid: run.workflowUid,
        workflowRev: run.workflowRev,
        stepId,
        runId
      })
      if (isPlanFailure(prepared.plan) || prepared.plan.hash === offer.planHash) {
        continue
      }
      writeTx(ctx, runOrigin(db, run, stepId), (scope, fx) =>
        pinPrepared(scope, prepared, (pinScope, plan) =>
          raiseOffer(pinScope, fx, { ...run, cursorStepId: stepId }, step, plan, offer.id)
        )
      )
    } catch (error) {
      ctx.log(`could not re-resolve the plan for ${runId}/${stepId}`, error)
    }
  }
}

/** The 1-based place of a queued run's step in its workflow's line, or null when it is not queued. */
export function queuePosition(db: DatabaseSync, run: RunRow): number | null {
  const step = run.cursorStepId ? readStep(db, run.id, run.cursorStepId) : null
  if (!step || step.state !== 'queued' || step.queuedAt === null) {
    return null
  }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS ahead FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE project_permitted(r.project_key) AND s.state = 'queued' AND r.workflow_uid = ? AND r.state IN ('queued', 'held')
         AND (s.queued_at < ? OR (s.queued_at = ? AND s.rowid < (SELECT rowid FROM workflow_steps WHERE run_id = ? AND step_id = ?)))`
    )
    .get(run.workflowUid, step.queuedAt, step.queuedAt, run.id, step.stepId)
  return (row ? readNumber(row, 'ahead') : 0) + 1
}
