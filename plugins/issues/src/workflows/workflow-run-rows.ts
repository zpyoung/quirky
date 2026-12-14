import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { SqliteRow } from '../issue-store'
import { IssuesError } from '../issues-error'
import type { IssueActor } from '../issue-types'
import {
  WORKFLOW_RUN_STATES,
  type PinnedPlan,
  type StepResource,
  type WorkflowEventKind,
  type WorkflowHoldReason,
  type WorkflowNeedsAttention,
  type WorkflowRunState,
  type WorkflowStepKind,
  type WorkflowStepOutput,
  type WorkflowStepState
} from './workflow-run-types'
import type { IssueWriteScope } from '../issue-store'
import {
  parseActor,
  readNumber,
  readNumberOrNull,
  readText,
  readTextOrNull
} from '../issues-row-mapping'
import {
  FailureSchema,
  LaunchIntentSchema,
  PinnedPlanSchema,
  StepResourceSchema,
  StepResultSchema,
  parseStored,
  type StepResult
} from './workflow-row-schemas'
import type { LaunchIntent } from './workflow-launch-ports'

export type RunRow = {
  id: string
  workflowUid: string
  workflowRev: number
  projectKey: string
  issueUid: string
  origin: 'automatic' | 'manual'
  claiming: boolean
  state: WorkflowRunState
  stateReason: string | null
  failure: { stepId: string; reason: string } | null
  cursorStepId: string | null
  preapprovedStepId: string | null
  preapprovedPlan: PinnedPlan | null
  startedBy: IssueActor
  createdAt: number
  updatedAt: number
  endedAt: number | null
}

export type StepRow = {
  runId: string
  stepId: string
  kind: WorkflowStepKind
  state: WorkflowStepState
  output: WorkflowStepOutput | null
  outputReason: string | null
  attempt: number
  plan: PinnedPlan | null
  offerId: string | null
  needsAttention: WorkflowNeedsAttention | null
  approvedBy: IssueActor | null
  approvedAt: number | null
  queuedAt: number | null
  launchIntent: LaunchIntent | null
  resource: StepResource | null
  result: StepResult | null
  detached: boolean
  waitUntil: number | null
  enteredAt: number
  updatedAt: number
  endedAt: number | null
}

export type Bind = SQLInputValue

const SLOT_KINDS = ['worktree_run', 'new_workstream', 'hand_to_bot'] as const
export const START_WORK_KINDS: readonly WorkflowStepKind[] = [
  'worktree_run',
  'new_workstream',
  'feed_workstream',
  'hand_to_bot'
]
export const SLOT_STEP_KINDS: readonly WorkflowStepKind[] = SLOT_KINDS
export const SLOT_STEP_STATES: readonly WorkflowStepState[] = ['launching', 'reconciling', 'active']

function oneOf<T extends string>(values: readonly T[], value: string, column: string): T {
  const match = values.find((candidate) => candidate === value)
  if (match === undefined) {
    throw new Error(`Workflow store column ${column} holds unknown value ${value}`)
  }
  return match
}

const STEP_STATES: readonly WorkflowStepState[] = [
  'review',
  'approval',
  'queued',
  'launching',
  'reconciling',
  'active',
  'waiting',
  'done',
  'failed'
]
const STEP_KINDS: readonly WorkflowStepKind[] = [
  'condition',
  'worktree_run',
  'new_workstream',
  'feed_workstream',
  'hand_to_bot',
  'wait',
  'issue_action',
  'notify'
]
const STEP_OUTPUTS: readonly WorkflowStepOutput[] = [
  'next',
  'yes',
  'no',
  'done',
  'failed',
  'met',
  'not_met'
]
const ATTENTION: readonly WorkflowNeedsAttention[] = ['stuck-pipeline', 'launch-uncertain']

export function runFromRow(row: SqliteRow): RunRow {
  return {
    id: readText(row, 'id'),
    workflowUid: readText(row, 'workflow_uid'),
    workflowRev: readNumber(row, 'workflow_rev'),
    projectKey: readText(row, 'project_key'),
    issueUid: readText(row, 'issue_uid'),
    origin: readText(row, 'origin') === 'manual' ? 'manual' : 'automatic',
    claiming: readNumber(row, 'claiming') === 1,
    state: oneOf(WORKFLOW_RUN_STATES, readText(row, 'state'), 'state'),
    stateReason: readTextOrNull(row, 'state_reason'),
    failure: parseStored(FailureSchema, readTextOrNull(row, 'failure_json')),
    cursorStepId: readTextOrNull(row, 'cursor_step_id'),
    preapprovedStepId: readTextOrNull(row, 'preapproved_step_id'),
    preapprovedPlan: parseStored(PinnedPlanSchema, readTextOrNull(row, 'preapproved_plan_json')),
    startedBy: parseActor(readText(row, 'started_by_json')),
    createdAt: readNumber(row, 'created_at'),
    updatedAt: readNumber(row, 'updated_at'),
    endedAt: readNumberOrNull(row, 'ended_at')
  }
}

export function stepFromRow(row: SqliteRow): StepRow {
  const approvedBy = readTextOrNull(row, 'approved_by_json')
  const attention = readTextOrNull(row, 'needs_attention')
  const output = readTextOrNull(row, 'output')
  return {
    runId: readText(row, 'run_id'),
    stepId: readText(row, 'step_id'),
    kind: oneOf(STEP_KINDS, readText(row, 'kind'), 'kind'),
    state: oneOf(STEP_STATES, readText(row, 'state'), 'state'),
    output: output === null ? null : oneOf(STEP_OUTPUTS, output, 'output'),
    outputReason: readTextOrNull(row, 'output_reason'),
    attempt: readNumber(row, 'attempt'),
    plan: parseStored(PinnedPlanSchema, readTextOrNull(row, 'plan_json')),
    offerId: readTextOrNull(row, 'offer_id'),
    needsAttention: attention === null ? null : oneOf(ATTENTION, attention, 'needs_attention'),
    approvedBy: approvedBy === null ? null : parseActor(approvedBy),
    approvedAt: readNumberOrNull(row, 'approved_at'),
    queuedAt: readNumberOrNull(row, 'queued_at'),
    launchIntent: parseStored(LaunchIntentSchema, readTextOrNull(row, 'launch_intent_json')),
    resource: parseStored(StepResourceSchema, readTextOrNull(row, 'resource_json')),
    result: parseStored(StepResultSchema, readTextOrNull(row, 'result_json')),
    detached: readNumber(row, 'detached') === 1,
    waitUntil: readNumberOrNull(row, 'wait_until'),
    enteredAt: readNumber(row, 'entered_at'),
    updatedAt: readNumber(row, 'updated_at'),
    endedAt: readNumberOrNull(row, 'ended_at')
  }
}

export function readRun(db: DatabaseSync, runId: string): RunRow | null {
  const row = db.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(runId)
  return row ? runFromRow(row) : null
}

export function requireRun(db: DatabaseSync, runId: string): RunRow {
  const run = readRun(db, runId)
  if (!run) {
    throw new IssuesError('not_found', 'Workflow run not found')
  }
  return run
}

export function readStep(db: DatabaseSync, runId: string, stepId: string): StepRow | null {
  const row = db
    .prepare('SELECT * FROM workflow_steps WHERE run_id = ? AND step_id = ?')
    .get(runId, stepId)
  return row ? stepFromRow(row) : null
}

export function requireStep(db: DatabaseSync, runId: string, stepId: string): StepRow {
  const step = readStep(db, runId, stepId)
  if (!step) {
    throw new IssuesError('not_found', 'Workflow step not found')
  }
  return step
}

export function listSteps(db: DatabaseSync, runId: string): StepRow[] {
  return db
    .prepare('SELECT * FROM workflow_steps WHERE run_id = ? ORDER BY entered_at, rowid')
    .all(runId)
    .map(stepFromRow)
}

export function listStepsInStates(
  db: DatabaseSync,
  states: readonly WorkflowStepState[]
): StepRow[] {
  return db
    .prepare(
      `SELECT * FROM workflow_steps
       WHERE run_id IN (SELECT id FROM workflow_runs WHERE project_permitted(project_key)) AND state IN (SELECT value FROM json_each(?)) ORDER BY entered_at, rowid`
    )
    .all(JSON.stringify(states))
    .map(stepFromRow)
}

export function listRunsInStates(db: DatabaseSync, states: WorkflowRunState[]): RunRow[] {
  return db
    .prepare(
      `SELECT * FROM workflow_runs
       WHERE project_permitted(project_key) AND state IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`
    )
    .all(JSON.stringify(states))
    .map(runFromRow)
}

type RunPatch = Partial<{
  state: WorkflowRunState
  state_reason: string | null
  failure_json: string | null
  cursor_step_id: string | null
  ended_at: number | null
}>

type StepPatch = Partial<{
  state: WorkflowStepState
  output: WorkflowStepOutput | null
  output_reason: string | null
  attempt: number
  plan_json: string | null
  offer_id: string | null
  needs_attention: WorkflowNeedsAttention | null
  approved_by_json: string | null
  approved_at: number | null
  queued_at: number | null
  launch_intent_json: string | null
  resource_json: string | null
  result_json: string | null
  detached: number
  wait_until: number | null
  ended_at: number | null
}>

function assignments(patch: Record<string, Bind | undefined>): { sql: string; values: Bind[] } {
  const entries = Object.entries(patch).filter(
    (entry): entry is [string, Bind] => entry[1] !== undefined
  )
  return {
    sql: entries.map(([column]) => `${column} = ?`).join(', '),
    values: entries.map(([, value]) => value)
  }
}

/** Updates the run and touches its project so clients refetch. */
export function updateRun(scope: IssueWriteScope, run: RunRow, patch: RunPatch): void {
  const { sql, values } = assignments(patch)
  scope.db
    .prepare(`UPDATE workflow_runs SET ${sql}${sql ? ', ' : ''}updated_at = ? WHERE id = ?`)
    .run(...values, scope.now, run.id)
  scope.touch(run.projectKey)
}

export function updateStep(
  scope: IssueWriteScope,
  step: Pick<StepRow, 'runId' | 'stepId'>,
  patch: StepPatch
): void {
  const { sql, values } = assignments(patch)
  scope.db
    .prepare(
      `UPDATE workflow_steps SET ${sql}${sql ? ', ' : ''}updated_at = ? WHERE run_id = ? AND step_id = ?`
    )
    .run(...values, scope.now, step.runId, step.stepId)
}

export function insertStep(
  scope: IssueWriteScope,
  input: {
    runId: string
    stepId: string
    kind: WorkflowStepKind
    state: WorkflowStepState
    plan?: PinnedPlan | null
    offerId?: string | null
    approvedBy?: IssueActor | null
    approvedAt?: number | null
    queuedAt?: number | null
    waitUntil?: number | null
    launchIntent?: LaunchIntent | null
  }
): void {
  const latest = scope.db
    .prepare(
      'SELECT attempt, ended_at FROM workflow_step_attempts WHERE run_id = ? AND step_id = ? ORDER BY attempt DESC LIMIT 1'
    )
    .get(input.runId, input.stepId)
  const reusesOpenAttempt = latest !== undefined && readNumberOrNull(latest, 'ended_at') === null
  const attempt = latest ? readNumber(latest, 'attempt') + (reusesOpenAttempt ? 0 : 1) : 1
  scope.db
    .prepare(
      `INSERT INTO workflow_steps (run_id, step_id, kind, state, attempt, plan_json, offer_id,
         approved_by_json, approved_at, queued_at, launch_intent_json, wait_until, entered_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.runId,
      input.stepId,
      input.kind,
      input.state,
      attempt,
      input.plan ? JSON.stringify(input.plan) : null,
      input.offerId ?? null,
      input.approvedBy ? JSON.stringify(input.approvedBy) : null,
      input.approvedAt ?? null,
      input.queuedAt ?? null,
      input.launchIntent ? JSON.stringify(input.launchIntent) : null,
      input.waitUntil ?? null,
      scope.now,
      scope.now
    )
  if (!reusesOpenAttempt) {
    scope.db
      .prepare(
        'INSERT INTO workflow_step_attempts (run_id, step_id, attempt, started_at) VALUES (?, ?, ?, ?)'
      )
      .run(input.runId, input.stepId, attempt, scope.now)
  }
}

export function endAttempt(
  scope: IssueWriteScope,
  step: Pick<StepRow, 'runId' | 'stepId' | 'attempt'>,
  outcome: string,
  reason: string | null,
  resource: StepResource | null
): void {
  scope.db
    .prepare(
      `UPDATE workflow_step_attempts
       SET ended_at = ?, outcome = ?, reason = ?, resource_json = COALESCE(?, resource_json)
       WHERE run_id = ? AND step_id = ? AND attempt = ?`
    )
    .run(
      scope.now,
      outcome,
      reason,
      resource ? JSON.stringify(resource) : null,
      step.runId,
      step.stepId,
      step.attempt
    )
}

export function attemptEnded(
  db: DatabaseSync,
  step: Pick<StepRow, 'runId' | 'stepId' | 'attempt'>
): boolean {
  const row = db
    .prepare(
      'SELECT ended_at FROM workflow_step_attempts WHERE run_id = ? AND step_id = ? AND attempt = ?'
    )
    .get(step.runId, step.stepId, step.attempt)
  return row !== undefined && readNumberOrNull(row, 'ended_at') !== null
}

export type EventDraft = {
  projectKey: string
  issueUid: string | null
  runId: string | null
  workflowUid: string | null
  stepId: string | null
  kind: WorkflowEventKind
  actor: IssueActor
  summary: string
  data?: Record<string, unknown>
}

export function insertEvent(scope: IssueWriteScope, draft: EventDraft): void {
  scope.db
    .prepare(
      `INSERT INTO workflow_events (project_key, issue_uid, run_id, workflow_uid, step_id, at, kind,
         actor_json, summary, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      draft.projectKey,
      draft.issueUid,
      draft.runId,
      draft.workflowUid,
      draft.stepId,
      scope.now,
      draft.kind,
      JSON.stringify(draft.actor),
      draft.summary,
      draft.data ? JSON.stringify(draft.data) : null
    )
  scope.touch(draft.projectKey)
}

export function listHolds(
  db: DatabaseSync,
  runId: string
): { reason: WorkflowHoldReason; detail: string | null }[] {
  return db
    .prepare(
      'SELECT reason, detail FROM workflow_run_holds WHERE run_id = ? ORDER BY created_at, rowid'
    )
    .all(runId)
    .map((row) => ({
      reason: oneOf<WorkflowHoldReason>(
        ['branch', 'paused', 'workflow-paused', 'chain-depth'],
        readText(row, 'reason'),
        'reason'
      ),
      detail: readTextOrNull(row, 'detail')
    }))
}

export {
  insertOffer,
  openOffer,
  readOffer,
  setOfferStatus,
  type OfferRow
} from './workflow-offer-rows'
