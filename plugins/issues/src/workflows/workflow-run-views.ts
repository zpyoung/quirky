import type { DatabaseSync } from 'node:sqlite'
import type { SqliteRow } from '../issue-store'
import type { IssueActor } from '../issue-types'
import type {
  WorkflowEvent,
  WorkflowEventKind,
  WorkflowOffer,
  WorkflowRunDetail,
  WorkflowRunState,
  WorkflowRunSummary,
  WorkflowStepView
} from './workflow-run-types'
import {
  loadIssue,
  parseActor,
  parseJsonRecord,
  readNumber,
  readNumberOrNull,
  readText,
  readTextOrNull
} from '../issues-row-mapping'
import { readGuard } from './workflow-branch-guard'
import { readDefinition } from './workflow-definitions'
import {
  listHolds,
  listSteps,
  openOffer,
  requireRun,
  runFromRow,
  type OfferRow,
  type RunRow,
  type StepRow
} from './workflow-run-rows'
import { queuePosition } from './workflow-start-gates'

const EVENT_KINDS: readonly WorkflowEventKind[] = [
  'matched',
  'skipped',
  'not-applicable',
  'held',
  'released',
  'approval-requested',
  'offer-superseded',
  'approved',
  'dismissed',
  'queued',
  'launched',
  'reconciling',
  'needs-attention',
  'step-done',
  'step-failed',
  'wait-met',
  'wait-not-met',
  'wait-overridden',
  'dropped',
  'retried',
  'canceled',
  'run-done',
  'run-failed',
  'workflow-paused',
  'workflow-archived',
  'workflow-restored',
  'revision-proposed',
  'revision-accepted',
  'revision-rejected'
]

export type RunListFilter = {
  projectKeys: string[]
  states?: WorkflowRunState[]
  workflowUid?: string
  issueUid?: string
  beforeRunId?: string
  limit?: number
}

export function offerView(offer: OfferRow): WorkflowOffer {
  return {
    id: offer.id,
    kind: offer.kind,
    workflowRev: offer.workflowRev,
    plan: offer.plan,
    status: offer.status,
    createdAt: offer.createdAt,
    replaces: offer.replaces
  }
}

function attemptsOf(db: DatabaseSync, runId: string, stepId: string): WorkflowStepView['attempts'] {
  return db
    .prepare(
      `SELECT attempt, started_at, ended_at, outcome, reason FROM workflow_step_attempts
       WHERE run_id = ? AND step_id = ? ORDER BY attempt`
    )
    .all(runId, stepId)
    .map((row) => ({
      attempt: readNumber(row, 'attempt'),
      startedAt: readNumber(row, 'started_at'),
      endedAt: readNumberOrNull(row, 'ended_at'),
      outcome: readTextOrNull(row, 'outcome'),
      reason: readTextOrNull(row, 'reason')
    }))
}

function stepView(db: DatabaseSync, step: StepRow): WorkflowStepView {
  const filed = step.result?.filedIssueUid ? loadIssue(db, step.result.filedIssueUid) : undefined
  return {
    stepId: step.stepId,
    kind: step.kind,
    state: step.state,
    output: step.output,
    outputReason: step.outputReason,
    needsAttention: step.needsAttention,
    plan: step.plan,
    resource: step.resource,
    result: step.result
      ? {
          ...(step.result.prUrl ? { prUrl: step.result.prUrl } : {}),
          ...(filed ? { filedIssueId: filed.id } : {}),
          ...(step.result.error ? { error: step.result.error } : {})
        }
      : null,
    waitUntil: step.waitUntil,
    attempts: attemptsOf(db, step.runId, step.stepId)
  }
}

function eventKind(value: string): WorkflowEventKind {
  const kind = EVENT_KINDS.find((candidate) => candidate === value)
  if (!kind) {
    throw new Error(`Unknown workflow event kind ${value}`)
  }
  return kind
}

export function eventFromRow(db: DatabaseSync, row: SqliteRow): WorkflowEvent {
  const issueUid = readTextOrNull(row, 'issue_uid')
  const actor: IssueActor = parseActor(readText(row, 'actor_json'))
  return {
    id: readNumber(row, 'id'),
    projectKey: readText(row, 'project_key'),
    issueUid,
    issueId: issueUid ? (loadIssue(db, issueUid)?.id ?? null) : null,
    runId: readTextOrNull(row, 'run_id'),
    workflowUid: readTextOrNull(row, 'workflow_uid'),
    stepId: readTextOrNull(row, 'step_id'),
    at: readNumber(row, 'at'),
    kind: eventKind(readText(row, 'kind')),
    actor,
    summary: readText(row, 'summary'),
    data: parseJsonRecord(readTextOrNull(row, 'data_json')) ?? null
  }
}

function summaryOf(db: DatabaseSync, run: RunRow): WorkflowRunSummary {
  const definition = readDefinition(db, run.workflowUid, run.workflowRev)
  const issue = loadIssue(db, run.issueUid)
  const steps = listSteps(db, run.id)
  const cursor = steps.find((step) => step.stepId === run.cursorStepId) ?? null
  const guard = readGuard(db, run.id)
  const offer = run.cursorStepId ? openOffer(db, run.id, run.cursorStepId) : null
  const launched = steps.findLast((step) => step.resource !== null)
  const stepNames = Object.keys(definition.steps)
  return {
    id: run.id,
    workflowUid: run.workflowUid,
    workflowName: definition.name,
    workflowRev: run.workflowRev,
    issueId: issue?.id ?? '',
    issueTitle: issue?.title ?? '',
    origin: run.origin,
    claiming: run.claiming,
    state: run.state,
    holds: listHolds(db, run.id),
    stateReason: run.stateReason,
    cursorStepId: run.cursorStepId,
    stepIndex: run.cursorStepId ? stepNames.indexOf(run.cursorStepId) + 1 : 0,
    stepCount: stepNames.length,
    queuePosition: queuePosition(db, run),
    offer: offer ? offerView(offer) : null,
    needsAttention:
      cursor?.needsAttention ?? steps.find((step) => step.needsAttention)?.needsAttention ?? null,
    failure: run.failure,
    resource: cursor?.resource ?? launched?.resource ?? null,
    guard: guard ? { branch: guard.branch, status: guard.status } : null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt
  }
}

export function loadRunSummary(db: DatabaseSync, runId: string): WorkflowRunSummary {
  return summaryOf(db, requireRun(db, runId))
}

export function loadRunDetail(db: DatabaseSync, runId: string): WorkflowRunDetail {
  const run = requireRun(db, runId)
  const events = db
    .prepare('SELECT * FROM workflow_events WHERE run_id = ? ORDER BY id')
    .all(runId)
    .map((row) => eventFromRow(db, row))
  return {
    ...summaryOf(db, run),
    definition: readDefinition(db, run.workflowUid, run.workflowRev),
    steps: listSteps(db, runId).map((step) => stepView(db, step)),
    events
  }
}

/** Runs of the given projects, newest first, optionally narrowed by state, workflow or issue. */
export function listRunSummaries(db: DatabaseSync, filter: RunListFilter): WorkflowRunSummary[] {
  const rows = db
    .prepare(
      `SELECT * FROM workflow_runs
       WHERE project_key IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR state IN (SELECT value FROM json_each(?)))
         AND (? IS NULL OR workflow_uid = ?)
         AND (? IS NULL OR issue_uid = ?)
         AND (? IS NULL OR (created_at,rowid) < (
           SELECT created_at,rowid FROM workflow_runs WHERE id=?
           AND project_key IN (SELECT value FROM json_each(?))
         ))
       ORDER BY created_at DESC, rowid DESC LIMIT ?`
    )
    .all(
      JSON.stringify(filter.projectKeys),
      filter.states ? JSON.stringify(filter.states) : null,
      filter.states ? JSON.stringify(filter.states) : null,
      filter.workflowUid ?? null,
      filter.workflowUid ?? null,
      filter.issueUid ?? null,
      filter.issueUid ?? null,
      filter.beforeRunId ?? null,
      filter.beforeRunId ?? null,
      JSON.stringify(filter.projectKeys),
      filter.limit ?? 200
    )
  return rows.map((row) => summaryOf(db, runFromRow(row)))
}
