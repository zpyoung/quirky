import {
  DAY_MS,
  WORKFLOW_ACTOR,
  newId,
  runOrigin,
  timeoutMs,
  writeTx
} from './workflow-engine-context'
import type { EngineContext, TxEffects } from './workflow-engine-context'
import type Database from '../../sqlite/sync-database'
import type { IssueActor } from '../../../shared/issues/issue-types'
import type { WorkflowEventKind } from '../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowStep } from '../../../shared/issues/workflows/workflow-types'
import type { IssueWriteScope } from '../issue-store'
import { readProject } from '../issues-projects'
import { readText, requireIssue } from '../issues-row-mapping'
import {
  GUARD_PROBE_INTERVAL_MS,
  evaluateBranch,
  type BranchVerdict
} from './workflow-branch-guard'
import { readDefinition } from './workflow-definitions'
import { recomputeRunState } from './workflow-holds'
import type { ReviewProbeResult } from './workflow-launch-ports'
import {
  START_WORK_KINDS,
  endAttempt,
  insertEvent,
  insertOffer,
  insertStep,
  listSteps,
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
import { takeOutput } from './workflow-step-outcomes'

type WaitStep = Extract<WorkflowStep, { type: 'wait' }>
type WaitDecision = { output: 'met' | 'not_met'; reason: string | null }

const TIMED_OUT = 'timed out'

/**
 * Ends a wait on `met` or `not_met` and moves the run along that output. Whatever offer the wait
 * still has open is ended, and the sentence names the workflow.
 */
export function completeWait(
  scope: IssueWriteScope,
  fx: TxEffects,
  runId: string,
  stepId: string,
  decision: WaitDecision,
  kind: Extract<WorkflowEventKind, 'wait-met' | 'wait-not-met' | 'wait-overridden'>,
  actor: IssueActor = WORKFLOW_ACTOR
): void {
  const step = requireStep(scope.db, runId, stepId)
  if (step.state !== 'waiting') {
    return
  }
  const run = requireRun(scope.db, runId)
  updateStep(scope, step, {
    state: 'done',
    output: decision.output,
    output_reason: decision.reason,
    ended_at: scope.now
  })
  endAttempt(scope, step, decision.output, decision.reason, null)
  const offer = openOffer(scope.db, runId, stepId)
  if (offer) {
    setOfferStatus(scope, offer.id, 'ended', null)
    fx.attention((port) => port.resolve({ kind: 'offer', offerId: offer.id }, 'ended'))
  }
  const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId,
    workflowUid: run.workflowUid,
    stepId,
    kind,
    actor,
    summary:
      decision.output === 'met'
        ? `Workflow ${name}: ${stepId} was met${decision.reason ? ` (${decision.reason})` : ''}`
        : `Workflow ${name}: ${stepId} was not met: ${decision.reason ?? 'no reason given'}`
  })
  takeOutput(scope, fx, runId, stepId, decision.output, decision.reason, actor)
}

/** The nearest earlier start-work step, which is where a PR or branch wait looks for its subject. */
function nearestStartWork(db: Database.Database, run: RunRow, step: StepRow): StepRow | null {
  const steps = listSteps(db, run.id)
  const index = steps.findIndex((candidate) => candidate.stepId === step.stepId)
  const earlier = steps.slice(0, index === -1 ? steps.length : index)
  return earlier.findLast((candidate) => START_WORK_KINDS.includes(candidate.kind)) ?? null
}

async function probeReview(probe: () => Promise<ReviewProbeResult>): Promise<ReviewProbeResult> {
  try {
    return await probe()
  } catch (error) {
    return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
  }
}

/** Keeps the review and branch head a probe found, so a reused branch name never reads another review. */
function rememberBranchReview(
  ctx: EngineContext,
  run: RunRow,
  step: StepRow,
  verdict: BranchVerdict
): void {
  const { identity, headCommit } = verdict
  const learnsReview = identity !== null && !step.result?.review
  const learnsHead = headCommit !== null && headCommit !== step.result?.branchHead
  if (!learnsReview && !learnsHead) {
    return
  }
  writeTx(ctx, runOrigin(ctx.store.connection(), run, step.stepId), (scope) => {
    const current = readStep(scope.db, run.id, step.stepId)
    if (!current || current.state !== 'waiting') {
      return
    }
    updateStep(scope, current, {
      result_json: JSON.stringify({
        ...current.result,
        ...(identity && !current.result?.review ? { review: identity } : {}),
        ...(headCommit && learnsHead ? { branchHead: headCommit } : {})
      })
    })
  })
}

async function decideWait(
  ctx: EngineContext,
  run: RunRow,
  step: StepRow,
  wait: WaitStep,
  throttled: boolean
): Promise<WaitDecision | null> {
  const db = ctx.store.connection()
  const now = ctx.now()
  const timedOut = step.waitUntil !== null && now >= step.waitUntil
  const timeout: WaitDecision = { output: 'not_met', reason: TIMED_OUT }
  switch (wait.for) {
    case 'days':
      if (now - step.enteredAt >= (wait.days ?? 0) * DAY_MS) {
        return { output: 'met', reason: null }
      }
      return timedOut ? timeout : null
    case 'approval': {
      const offer = step.offerId ? openOffer(db, run.id, step.stepId) : null
      return offer && timedOut ? timeout : null
    }
    case 'pr_merged': {
      const earlier = nearestStartWork(db, run, step)
      const prUrl = earlier?.result?.prUrl
      if (!prUrl) {
        return { output: 'not_met', reason: 'no PR' }
      }
      const ports = ctx.ports()
      if (!ports || (throttled && !timedOut)) {
        return timedOut ? timeout : null
      }
      const found = await probeReview(() => ports.review.byUrl(prUrl))
      if (found.state === 'merged') {
        return { output: 'met', reason: null }
      }
      if (found.state === 'closed') {
        return { output: 'not_met', reason: 'closed unmerged' }
      }
      return timedOut ? timeout : null
    }
    case 'branch_merged': {
      const earlier = nearestStartWork(db, run, step)
      const repoId = earlier?.plan?.repoId
      const branch = earlier?.launchIntent?.branchName
      if (!repoId || !branch) {
        return { output: 'not_met', reason: 'no branch' }
      }
      const ports = ctx.ports()
      if (!ports || (throttled && !timedOut)) {
        return timedOut ? timeout : null
      }
      const verdict = await evaluateBranch(ports.review, {
        repoId,
        branch,
        headCommit: step.result?.branchHead ?? null,
        baseRef: earlier?.plan?.baseRef ?? null,
        known: step.result?.review ?? null
      })
      rememberBranchReview(ctx, run, step, verdict)
      if (verdict.status === 'merged') {
        return { output: 'met', reason: null }
      }
      if (verdict.status === 'abandoned') {
        return { output: 'not_met', reason: verdict.reason ?? 'branch abandoned' }
      }
      return timedOut ? timeout : null
    }
  }
}

/**
 * Checks one waiting step and takes its output when its event has happened, its subject is
 * gone, or its timeout has passed. A review is probed at most once per interval unless `force`
 * is set. Returns whether the wait ended.
 */
export async function evaluateWait(
  ctx: EngineContext,
  runId: string,
  stepId: string,
  options: { force?: boolean } = {}
): Promise<boolean> {
  const db = ctx.store.connection()
  const run = readRun(db, runId)
  const step = readStep(db, runId, stepId)
  const wait = run ? readDefinition(db, run.workflowUid, run.workflowRev).steps[stepId] : undefined
  if (!run || !step || step.state !== 'waiting' || wait?.type !== 'wait') {
    return false
  }
  const key = `wait:${runId}:${stepId}`
  const last = ctx.probedAt.get(key)
  const throttled =
    !options.force && last !== undefined && ctx.now() - last < GUARD_PROBE_INTERVAL_MS
  if (!throttled) {
    ctx.probedAt.set(key, ctx.now())
  }
  const decision = await decideWait(ctx, run, step, wait, throttled)
  if (!decision) {
    return false
  }
  writeTx(ctx, runOrigin(db, run, stepId), (scope, fx) =>
    completeWait(
      scope,
      fx,
      runId,
      stepId,
      decision,
      decision.output === 'met' ? 'wait-met' : 'wait-not-met'
    )
  )
  return true
}

/** Evaluates every waiting step of a live run; returns how many ended. */
export async function evaluateWaits(
  ctx: EngineContext,
  options: { force?: boolean } = {}
): Promise<number> {
  const rows = ctx.store
    .connection()
    .prepare(
      `SELECT s.run_id, s.step_id FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE s.state = 'waiting' AND s.kind = 'wait' AND r.state IN ('waiting', 'pending')
       ORDER BY s.entered_at, s.rowid`
    )
    .all()
  let ended = 0
  for (const row of rows) {
    const runId = readText(row, 'run_id')
    const stepId = readText(row, 'step_id')
    try {
      ended += (await evaluateWait(ctx, runId, stepId, options)) ? 1 : 0
    } catch (error) {
      ctx.log(`could not evaluate wait ${runId}/${stepId}`, error)
    }
  }
  return ended
}

/**
 * Enters a wait: it gets its deadline, an approval wait raises its own offer, and the wait is
 * evaluated at once so an event that already happened passes immediately.
 */
export async function enterWait(
  ctx: EngineContext,
  run: RunRow,
  stepId: string,
  wait: WaitStep
): Promise<boolean> {
  const db = ctx.store.connection()
  writeTx(ctx, runOrigin(db, run, stepId), (scope, fx) => {
    const waitUntil = scope.now + timeoutMs(wait.timeout)
    const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
    if (wait.for === 'approval') {
      const offerId = newId('wfo')
      insertStep(scope, {
        runId: run.id,
        stepId,
        kind: 'wait',
        state: 'waiting',
        offerId,
        waitUntil
      })
      insertOffer(scope, {
        id: offerId,
        runId: run.id,
        stepId,
        kind: 'wait',
        workflowRev: run.workflowRev,
        plan: null
      })
      const issue = requireIssue(scope.db, run.issueUid)
      const projectLabel = readProject(scope.db, run.projectKey)?.prefix ?? run.projectKey
      insertEvent(scope, {
        projectKey: run.projectKey,
        issueUid: run.issueUid,
        runId: run.id,
        workflowUid: run.workflowUid,
        stepId,
        kind: 'approval-requested',
        actor: WORKFLOW_ACTOR,
        summary: `Workflow ${name} is waiting for approval to continue`
      })
      fx.attention((port) =>
        port.request({
          subject: { kind: 'offer', offerId },
          title: `Continue ${name}?`,
          text: `Workflow "${name}" is waiting for approval to continue on ${issue.id}`,
          projectLabel,
          issueId: issue.id
        })
      )
    } else {
      insertStep(scope, { runId: run.id, stepId, kind: 'wait', state: 'waiting', waitUntil })
    }
    recomputeRunState(scope, run.id)
  })
  await evaluateWait(ctx, run.id, stepId, { force: true })
  return true
}
