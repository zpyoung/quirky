import { IssuesError } from '../../../shared/issues/issues-error'
import { isIssueClosed, type IssueActor } from '../../../shared/issues/issue-types'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type IssueMatchFacts,
  type PinnedPlan,
  type WorkflowRunPreview,
  type WorkflowRunSummary
} from '../../../shared/issues/workflows/workflow-run-types'
import {
  WORKFLOW_END_STEP,
  type WorkflowDefinition
} from '../../../shared/issues/workflows/workflow-types'
import {
  matchesCriteria,
  matchesTrigger
} from '../../../shared/issues/workflows/workflow-trigger-match'
import type Database from '../../sqlite/sync-database'
import { readIssueMatchFacts, type IssueWriteScope } from '../issue-store'
import { loadIssue } from '../issues-row-mapping'
import { guardTargetFor } from './workflow-branch-guard'
import { readDefinition, readWorkflow } from './workflow-definitions'
import { applyCreationHolds } from './workflow-detection'
import { SYSTEM_ORIGIN, writeTx, type EngineContext } from './workflow-engine-context'
import {
  basisIsStale,
  isPlanFailure,
  pinPrepared,
  preparePlan,
  type PreparedPlan
} from './workflow-plan'
import { reservationOf } from './workflow-reservations'
import { insertRun } from './workflow-run-create'
import { insertEvent } from './workflow-run-rows'
import { loadRunSummary } from './workflow-run-views'

export type StartRunItem = { issueUid: string; stepId: string | null; planHash: string | null }

/**
 * The first start-work step an issue would reach: conditions are evaluated against its facts,
 * and the other steps follow their primary output. Null when the run would end before any work.
 */
export function firstStartWorkStep(
  definition: WorkflowDefinition,
  facts: IssueMatchFacts | null
): string | null {
  const seen = new Set<string>()
  let ref = definition.start
  while (ref !== WORKFLOW_END_STEP && !seen.has(ref)) {
    seen.add(ref)
    const step = definition.steps[ref]
    if (!step) {
      return null
    }
    switch (step.type) {
      case 'action':
        return ref
      case 'condition':
        ref = facts && matchesCriteria(step.when, facts) ? step.yes : step.no
        break
      case 'wait':
        ref = step.met
        break
      case 'issue_action':
      case 'notify':
        ref = step.next
        break
    }
  }
  return null
}

const CLOSED_ISSUE_BLOCKER = 'the issue is closed'

function stale(items: { issueUid: string; reason: string }[]): IssuesError {
  return new IssuesError('conflict', 'This changed since you previewed it', {
    reason: 'preview_stale',
    items
  })
}

/**
 * Starts manual runs for the previewed issues, or none. Each item names the first start-work
 * step and plan hash the preview showed; the engine prepares every plan again and refuses the
 * whole call when any differs. The runs are then created in one transaction, each approved for
 * that step only with the plan it previewed.
 */
export async function startManualRuns(
  ctx: EngineContext,
  input: { workflowUid: string; workflowRev: number; items: StartRunItem[] },
  actor: IssueActor
): Promise<WorkflowRunSummary[]> {
  const db = ctx.store.connection()
  const workflow = readWorkflow(db, input.workflowUid)
  if (!workflow || workflow.archivedAt !== null || workflow.liveRev === null) {
    throw new IssuesError('invalid_argument', 'This workflow cannot be run', {
      reason: 'workflow_not_runnable'
    })
  }
  if (workflow.liveRev !== input.workflowRev) {
    throw stale(
      input.items.map((item) => ({ issueUid: item.issueUid, reason: 'workflow changed' }))
    )
  }
  const definition = readDefinition(db, workflow.uid, workflow.liveRev)
  const prepared = new Map<string, PreparedPlan>()
  const mismatches: { issueUid: string; reason: string }[] = []
  for (const item of input.items) {
    const facts = readIssueMatchFacts(db, item.issueUid)
    if (facts && isIssueClosed(facts.status)) {
      mismatches.push({ issueUid: item.issueUid, reason: CLOSED_ISSUE_BLOCKER })
      continue
    }
    const stepId = firstStartWorkStep(definition, facts)
    if (stepId !== item.stepId) {
      mismatches.push({ issueUid: item.issueUid, reason: 'its first step changed' })
      continue
    }
    if (stepId === null) {
      continue
    }
    const plan = await preparePlan(ctx, {
      issueUid: item.issueUid,
      workflowUid: workflow.uid,
      workflowRev: workflow.liveRev,
      stepId,
      runId: null
    })
    if (isPlanFailure(plan.plan) || plan.plan.hash !== item.planHash) {
      mismatches.push({ issueUid: item.issueUid, reason: 'its plan changed' })
      continue
    }
    prepared.set(item.issueUid, plan)
  }
  if (mismatches.length > 0) {
    throw stale(mismatches)
  }
  const runIds = writeTx(ctx, SYSTEM_ORIGIN, (scope) => {
    const unavailable = input.items.filter((item) => {
      const plan = prepared.get(item.issueUid)
      const facts = readIssueMatchFacts(scope.db, item.issueUid)
      return (
        (facts !== null && isIssueClosed(facts.status)) ||
        (plan !== undefined && basisIsStale(scope, plan.basis)) ||
        claimedElsewhere(scope.db, item.issueUid, scope.now, definition)
      )
    })
    if (unavailable.length > 0) {
      throw stale(
        unavailable.map((item) => ({
          issueUid: item.issueUid,
          reason: 'it is no longer available'
        }))
      )
    }
    return input.items.map((item) =>
      startOne(
        scope,
        { ...workflow, rev: workflow.liveRev ?? 0 },
        definition,
        item,
        prepared.get(item.issueUid),
        actor
      )
    )
  })
  return runIds.map((runId) => loadRunSummary(db, runId))
}

function startOne(
  scope: IssueWriteScope,
  workflow: { uid: string; projectKey: string; rev: number },
  definition: WorkflowDefinition,
  item: StartRunItem,
  prepared: PreparedPlan | undefined,
  actor: IssueActor
): string {
  const create = (preapproved: { stepId: string; plan: PinnedPlan } | null): string =>
    insertRun(scope, {
      workflowUid: workflow.uid,
      workflowRev: workflow.rev,
      projectKey: workflow.projectKey,
      definition,
      issueUid: item.issueUid,
      origin: 'manual',
      startedBy: actor,
      preapproved
    })
  const holder: { runId: string | null } = { runId: null }
  const stepId = item.stepId
  if (prepared && stepId) {
    const result = pinPrepared(scope, prepared, (_scope, plan) => {
      holder.runId = create({ stepId, plan })
    })
    if (result === 'stale') {
      throw stale([{ issueUid: item.issueUid, reason: 'it changed while starting' }])
    }
  } else {
    holder.runId = create(null)
  }
  const { runId } = holder
  if (runId === null) {
    throw new Error('A manual run was not created')
  }
  insertEvent(scope, {
    projectKey: workflow.projectKey,
    issueUid: item.issueUid,
    runId,
    workflowUid: workflow.uid,
    stepId: null,
    kind: 'matched',
    actor,
    summary: `Workflow ${definition.name} was started by hand on ${loadIssue(scope.db, item.issueUid)?.id ?? 'the issue'}`
  })
  const facts = readIssueMatchFacts(scope.db, item.issueUid)
  if (!facts) {
    throw stale([{ issueUid: item.issueUid, reason: 'it is no longer available' }])
  }
  applyCreationHolds(
    scope,
    runId,
    { pausedReason: readWorkflow(scope.db, workflow.uid)?.pausedReason ?? null },
    facts
  )
  return runId
}

/** Whether a claiming workflow cannot take this issue because another run or a start holds it. */
function claimedElsewhere(
  db: Database.Database,
  issueUid: string,
  now: number,
  definition: WorkflowDefinition
): boolean {
  if (!definition.claimsIssue) {
    return false
  }
  const inFlight = db
    .prepare(
      `SELECT 1 AS present FROM workflow_runs
       WHERE issue_uid = ? AND claiming = 1 AND state IN (SELECT value FROM json_each(?))`
    )
    .get(issueUid, JSON.stringify(WORKFLOW_IN_FLIGHT_RUN_STATES))
  return inFlight !== undefined || reservationOf(db, issueUid, now) !== null
}

/**
 * What a manual run would do for each issue: whether it matches now, the first start-work step
 * and the plan it would pin, and whether another run or a start already holds the issue. The
 * ids and hash it returns are what `startManualRuns` checks against.
 */
export async function previewManualRuns(
  ctx: EngineContext,
  input: { workflowUid: string; issueUids: string[] }
): Promise<WorkflowRunPreview[]> {
  const db = ctx.store.connection()
  const workflow = readWorkflow(db, input.workflowUid)
  if (!workflow || workflow.archivedAt !== null || workflow.liveRev === null) {
    throw new IssuesError('invalid_argument', 'This workflow cannot be run', {
      reason: 'workflow_not_runnable'
    })
  }
  const definition = readDefinition(db, workflow.uid, workflow.liveRev)
  const previews: WorkflowRunPreview[] = []
  for (const issueUid of input.issueUids) {
    const issue = loadIssue(db, issueUid)
    const facts = readIssueMatchFacts(db, issueUid)
    if (!issue || !facts) {
      continue
    }
    const stepId = firstStartWorkStep(definition, facts)
    const closed = isIssueClosed(facts.status)
    const prepared =
      stepId && !closed
        ? await preparePlan(ctx, {
            issueUid,
            workflowUid: workflow.uid,
            workflowRev: workflow.liveRev,
            stepId,
            runId: null
          })
        : null
    const failure = prepared && isPlanFailure(prepared.plan) ? prepared.plan.reason : null
    const blockedBy =
      (closed ? CLOSED_ISSUE_BLOCKER : null) ??
      failure ??
      (claimedElsewhere(db, issueUid, ctx.now(), definition) ? 'it is already being worked' : null)
    const target = guardTargetFor(issue.filedBy, issue.projectKey)
    previews.push({
      issueId: issue.id,
      title: issue.title,
      priority: issue.priority,
      matchesNow: matchesTrigger(definition.trigger, facts, ctx.now()),
      startable: blockedBy === null,
      blockedBy,
      heldBy: target ? 'branch' : null,
      branch: target?.branch ?? null,
      stepId,
      plan: prepared && !isPlanFailure(prepared.plan) ? prepared.plan : null
    })
  }
  return previews
}
