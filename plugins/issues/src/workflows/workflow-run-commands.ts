import { digest } from '../profile.mjs'
import type { IssueWorkflowSettings } from './workflow-params'
import { IssuesError } from '../issues-error'
import type { IssueActor } from '../issue-types'
import type { ContinuingWork, WorkflowRunDetail } from './workflow-run-types'
import type { IssueWriteScope } from '../issue-store'
import { readText } from '../issues-row-mapping'
import {
  hostMaxActive,
  isPaused,
  META_HOST_MAX,
  META_PAUSED,
  SYSTEM_ORIGIN,
  runOrigin,
  setMeta,
  writeTx,
  type TxEffects,
  type EngineContext
} from './workflow-engine-context'
import { clearHold, isTerminalRunState, recomputeRunState, runIdsHolding } from './workflow-holds'
import { launcherFor, reenterForRetry } from './workflow-launch-reconcile'
import { endRun } from './workflow-run-finish'
import {
  SLOT_STEP_STATES,
  insertEvent,
  listHolds,
  listSteps,
  openOffer,
  readOffer,
  readRun,
  requireRun,
  requireStep,
  setOfferStatus,
  updateStep,
  type OfferRow
} from './workflow-run-rows'
import { loadRunDetail, offerView } from './workflow-run-views'
import { gateDeps, passCapGate } from './workflow-start-gates'
import { completeWait } from './workflow-waits'

function conflict(
  message: string,
  reason: string,
  details: Record<string, unknown> = {}
): IssuesError {
  return new IssuesError('conflict', message, { reason, ...details })
}

function requireOffer(ctx: EngineContext, offerId: string): OfferRow {
  const offer = readOffer(ctx.store.connection(), offerId)
  if (!offer) {
    throw new IssuesError('not_found', 'Workflow offer not found')
  }
  return offer
}

/** Why an offer can no longer be decided, as the error a caller sees; null while it is open. */
function offerRefusal(scope: IssueWriteScope, offer: OfferRow): IssuesError | null {
  switch (offer.status) {
    case 'review':
      return conflict('Imported offers require fresh review', 'offer_ended')
    case 'open':
      return null
    case 'approved':
      return conflict('This was already approved', 'already_approved')
    case 'superseded': {
      const current = openOffer(scope.db, offer.runId, offer.stepId)
      return conflict('This changed since you opened it', 'offer_superseded', {
        offer: current ? offerView(current) : null
      })
    }
    case 'dismissed':
    case 'ended':
      return conflict('This is no longer waiting for a decision', 'offer_ended')
  }
}

/**
 * Approves an offer by its id: a compare-and-set from `open` to `approved`, so what launches is
 * the plan that offer showed. An approval wait takes `met`; a start-work offer pins its plan on
 * the step and goes straight to the cap gate. The pump launches what the gate released.
 */
export function approveOffer(
  ctx: EngineContext,
  offerId: string,
  actor: IssueActor
): WorkflowRunDetail {
  const db = ctx.store.connection()
  const seen = requireOffer(ctx, offerId)
  const run = requireRun(db, seen.runId)
  writeTx(ctx, runOrigin(db, run, seen.stepId), (scope, fx) => {
    const offer = readOffer(scope.db, offerId)
    const refusal = offer ? offerRefusal(scope, offer) : null
    if (!offer || refusal) {
      throw refusal ?? new IssuesError('not_found', 'Workflow offer not found')
    }
    if (isTerminalRunState(requireRun(scope.db, offer.runId).state)) {
      throw conflict('This is no longer waiting for a decision', 'offer_ended')
    }
    const step = requireStep(scope.db, offer.runId, offer.stepId)
    if (step.state !== (offer.kind === 'wait' ? 'waiting' : 'approval')) {
      throw conflict('This is no longer waiting for a decision', 'offer_ended')
    }
    setOfferStatus(scope, offerId, 'approved', actor)
    fx.attention((port) => port.resolve({ kind: 'offer', offerId }, 'approved'))
    if (offer.kind === 'wait') {
      completeWait(
        scope,
        fx,
        offer.runId,
        offer.stepId,
        { output: 'met', reason: 'approved' },
        'wait-met',
        actor
      )
      return
    }
    updateStep(scope, step, {
      state: 'queued',
      plan_json: JSON.stringify(offer.plan),
      approved_by_json: JSON.stringify(actor),
      approved_at: scope.now
    })
    insertEvent(scope, {
      projectKey: run.projectKey,
      issueUid: run.issueUid,
      runId: run.id,
      workflowUid: run.workflowUid,
      stepId: offer.stepId,
      kind: 'approved',
      actor,
      summary: `Approved: ${offer.plan?.summary ?? 'the plan'}`
    })
    recomputeRunState(scope, run.id)
    passCapGate(scope, fx, run.id, offer.stepId, gateDeps(ctx))
  })
  return loadRunDetail(db, run.id)
}

/**
 * Dismisses a pending, held or queued run, which ends it `dismissed`. With the offer of an
 * approval wait it takes that wait's `not_met` output and the run goes on.
 */
export function dismissRun(
  ctx: EngineContext,
  input: { runId: string; offerId?: string },
  actor: IssueActor
): WorkflowRunDetail {
  const db = ctx.store.connection()
  const run = requireRun(db, input.runId)
  writeTx(ctx, runOrigin(db, run, run.cursorStepId), (scope, fx) => {
    const current = requireRun(scope.db, run.id)
    if (isTerminalRunState(current.state)) {
      throw conflict('This run has already ended', 'already_ended')
    }
    const offer = input.offerId ? readOffer(scope.db, input.offerId) : null
    if (input.offerId && (!offer || offer.runId !== run.id)) {
      throw new IssuesError('not_found', 'Workflow offer not found')
    }
    const refusal = offer ? offerRefusal(scope, offer) : null
    if (refusal) {
      throw refusal
    }
    const open =
      offer ?? (current.cursorStepId ? openOffer(scope.db, run.id, current.cursorStepId) : null)
    if (open) {
      setOfferStatus(scope, open.id, 'dismissed', actor)
      fx.attention((port) => port.resolve({ kind: 'offer', offerId: open.id }, 'dismissed'))
    }
    if (offer?.kind === 'wait') {
      completeWait(
        scope,
        fx,
        run.id,
        offer.stepId,
        { output: 'not_met', reason: 'dismissed' },
        'wait-not-met',
        actor
      )
      return
    }
    if (!['held', 'pending', 'queued', 'advancing'].includes(current.state)) {
      throw conflict('Only a pending, held or queued run can be dismissed', 'not_dismissable')
    }
    endRun(scope, fx, run.id, 'dismissed', null, actor)
  })
  return loadRunDetail(db, run.id)
}

/** Removes the branch hold, and the chain-depth hold, whatever the guard says. Pauses stay. */
export function releaseRun(
  ctx: EngineContext,
  input: { runId: string; mode: 'now' | 'against-base' },
  actor: IssueActor
): WorkflowRunDetail {
  const db = ctx.store.connection()
  const run = requireRun(db, input.runId)
  writeTx(ctx, runOrigin(db, run, run.cursorStepId), (scope) => {
    const current = requireRun(scope.db, run.id)
    if (isTerminalRunState(current.state)) {
      throw conflict('This run has already ended', 'already_ended')
    }
    const how = input.mode === 'now' ? 'released now' : 'released to run against the base branch'
    const removed = [
      clearHold(scope, current, 'branch', actor, `Branch hold ${how}`),
      clearHold(scope, current, 'chain-depth', actor, `Chain depth hold ${how}`)
    ]
    if (!removed.some(Boolean)) {
      throw conflict('This run has no hold to release', 'not_held')
    }
  })
  return loadRunDetail(db, run.id)
}

/** Takes a wait's `met` output as a person's override; the step records it as `manual override`. */
export function continueRunWait(
  ctx: EngineContext,
  input: { runId: string; stepId: string },
  actor: IssueActor
): WorkflowRunDetail {
  const db = ctx.store.connection()
  const run = requireRun(db, input.runId)
  writeTx(ctx, runOrigin(db, run, input.stepId), (scope, fx) => {
    const step = requireStep(scope.db, input.runId, input.stepId)
    if (step.kind !== 'wait' || step.state !== 'waiting') {
      throw conflict('This step is not waiting', 'not_waiting')
    }
    completeWait(
      scope,
      fx,
      input.runId,
      input.stepId,
      { output: 'met', reason: 'manual override' },
      'wait-overridden',
      actor
    )
  })
  return loadRunDetail(db, run.id)
}

export function retryRun(
  ctx: EngineContext,
  input: { runId: string; stepId?: string },
  actor: IssueActor
): WorkflowRunDetail {
  const db = ctx.store.connection()
  const run = requireRun(db, input.runId)
  writeTx(ctx, runOrigin(db, run, input.stepId ?? run.failure?.stepId ?? null), (scope, fx) => {
    reenterForRetry(scope, fx, input.runId, input.stepId, gateDeps(ctx), actor)
  })
  return loadRunDetail(db, run.id)
}

/**
 * Ends a run `canceled`. Work it launched keeps running and keeps its cap slot until it ends;
 * what keeps running is returned so the caller can offer to stop it.
 */
export function cancelRun(
  ctx: EngineContext,
  input: { runId: string },
  actor: IssueActor
): { run: WorkflowRunDetail; continuing: ContinuingWork[] } {
  const db = ctx.store.connection()
  const run = requireRun(db, input.runId)
  if (isTerminalRunState(run.state)) {
    throw conflict('This run has already ended', 'already_ended')
  }
  const ports = ctx.ports()
  const continuing = listSteps(db, run.id).flatMap((step) => {
    const launcher = ports && step.plan ? launcherFor(ports, step.plan.action) : null
    return launcher && step.resource && SLOT_STEP_STATES.includes(step.state)
      ? [launcher.describe(step.resource)]
      : []
  })
  writeTx(ctx, runOrigin(db, run, run.cursorStepId), (scope, fx) =>
    endRun(scope, fx, run.id, 'canceled', null, actor)
  )
  return { run: loadRunDetail(db, run.id), continuing }
}

/**
 * Pauses or resumes issue automation on this host. Active work continues. Resuming either
 * starts the runs held for the pause or dismisses them.
 */
function touchEveryProject(scope: IssueWriteScope): void {
  for (const row of scope.db
    .prepare('SELECT DISTINCT project_key FROM workflows WHERE project_permitted(project_key)')
    .all()) {
    scope.touch(readText(row, 'project_key'))
  }
}

function versionOfSettings(ctx: EngineContext) {
  const db = ctx.store.connection()
  const held = db
    .prepare(`SELECT r.id, r.updated_at, h.reason, h.created_at
    FROM workflow_runs r JOIN workflow_run_holds h ON h.run_id = r.id
    WHERE project_permitted(r.project_key) AND r.state = 'held'
      AND EXISTS(SELECT 1 FROM workflow_run_holds p WHERE p.run_id = r.id AND p.reason = 'paused')
    ORDER BY r.id, h.reason`)
    .all()
  const projects = ctx.service.approvedKeys().sort()
  return digest(JSON.stringify([projects, hostMaxActive(db), isPaused(db), held]))
}

export function updateAutomationSettings(
  ctx: EngineContext,
  input: IssueWorkflowSettings,
  actor: IssueActor
): string {
  if (!('expected' in input)) {
    return versionOfSettings(ctx)
  }
  writeTx(ctx, SYSTEM_ORIGIN, (scope, fx) => {
    if (versionOfSettings(ctx) !== input.expected) {
      throw conflict(
        'Automation settings or held runs changed. Refresh before trying again.',
        'stale_settings'
      )
    }
    if ('hostMaxActive' in input) {
      setMeta(scope, META_HOST_MAX, String(input.hostMaxActive))
    } else {
      changePause(scope, fx, input, actor)
    }
    touchEveryProject(scope)
  })
  return versionOfSettings(ctx)
}

type Pause = { paused: boolean; onResume?: 'start' | 'dismiss' }

function changePause(scope: IssueWriteScope, fx: TxEffects, input: Pause, actor: IssueActor) {
  setMeta(scope, META_PAUSED, input.paused ? '1' : '0')
  if (input.paused) {
    return
  }
  for (const runId of runIdsHolding(scope.db, 'paused')) {
    const run = readRun(scope.db, runId)
    if (run?.state !== 'held') {
      continue
    }
    const onlyPaused = listHolds(scope.db, runId).every((hold) => hold.reason === 'paused')
    if (input.onResume === 'dismiss' && onlyPaused) {
      endRun(scope, fx, runId, 'dismissed', 'automation was paused', actor)
    } else {
      clearHold(scope, run, 'paused', actor, 'Automation resumed')
    }
  }
}
