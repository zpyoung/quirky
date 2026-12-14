import { IssuesError } from '../../../shared/issues/issues-error'
import type { IssueRecord } from '../../../shared/issues/issue-types'
import type { WorkflowStepOutput } from '../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowStep } from '../../../shared/issues/workflows/workflow-types'
import { matchesCriteria } from '../../../shared/issues/workflows/workflow-trigger-match'
import { readIssueMatchFacts, type IssueWriteScope } from '../issue-store'
import { createIssue } from '../issues-create'
import { readProject } from '../issues-projects'
import { addRelation } from '../issues-relations'
import { requireIssue } from '../issues-row-mapping'
import { addComment, updateIssue } from '../issues-update'
import { touchIssueRow } from '../issues-writes'
import { readDefinition } from './workflow-definitions'
import {
  WORKFLOW_ACTOR,
  errorText,
  runOrigin,
  writeTx,
  type EngineContext,
  type TxEffects
} from './workflow-engine-context'
import {
  endAttempt,
  insertEvent,
  insertStep,
  listSteps,
  requireRun,
  updateStep,
  type RunRow
} from './workflow-run-rows'
import { takeOutput } from './workflow-step-outcomes'

const TEMPLATE_TOKEN = /\{\{\s*([a-z.]+)\s*\}\}/g
const ACTION_SAVEPOINT = 'wf_issue_action'

export type TemplateVars = {
  issue: IssueRecord
  prUrl: string
  error: string
  workflowName: string
}

function templateVars(scope: IssueWriteScope, run: RunRow): TemplateVars {
  const definition = readDefinition(scope.db, run.workflowUid, run.workflowRev)
  const earlier = listSteps(scope.db, run.id)
  const prUrl = earlier
    .toReversed()
    .map((step) => step.result?.prUrl)
    .find((url) => url !== undefined)
  return {
    issue: requireIssue(scope.db, run.issueUid),
    prUrl: prUrl ?? '',
    error: run.failure?.reason ?? '',
    workflowName: definition.name
  }
}

/** Substitutes the listed tokens; validation has already rejected any other placeholder. */
export function renderTemplate(text: string, vars: TemplateVars): string {
  return text.replace(TEMPLATE_TOKEN, (whole, token: string) => {
    switch (token) {
      case 'issue.id':
        return vars.issue.id
      case 'issue.title':
        return vars.issue.title
      case 'issue.kind':
        return vars.issue.kind
      case 'issue.priority':
        return vars.issue.priority
      case 'run.pr':
        return vars.prUrl
      case 'step.error':
        return vars.error
      case 'workflow.name':
        return vars.workflowName
      default:
        return whole
    }
  })
}

/** Inserts the step already finished, records its output and moves the run along it. */
function completeSimpleStep(
  scope: IssueWriteScope,
  fx: TxEffects,
  run: RunRow,
  step: WorkflowStep,
  stepId: string,
  output: WorkflowStepOutput,
  reason: string | null,
  result?: { filedIssueUid?: string }
): void {
  insertStep(scope, {
    runId: run.id,
    stepId,
    kind: step.type === 'action' ? step.action : step.type,
    state: 'done'
  })
  const failed = output === 'failed'
  updateStep(
    scope,
    { runId: run.id, stepId },
    {
      state: failed ? 'failed' : 'done',
      output,
      output_reason: reason,
      ended_at: scope.now,
      ...(result ? { result_json: JSON.stringify(result) } : {})
    }
  )
  const attempt = scope.db
    .prepare('SELECT attempt FROM workflow_steps WHERE run_id = ? AND step_id = ?')
    .get(run.id, stepId)
  endAttempt(
    scope,
    { runId: run.id, stepId, attempt: Number(attempt?.attempt ?? 1) },
    output,
    reason,
    null
  )
  const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
  insertEvent(scope, {
    projectKey: run.projectKey,
    issueUid: run.issueUid,
    runId: run.id,
    workflowUid: run.workflowUid,
    stepId,
    kind: failed ? 'step-failed' : 'step-done',
    actor: WORKFLOW_ACTOR,
    summary: failed
      ? `Workflow ${name}: ${stepId} failed: ${reason ?? 'unknown error'}`
      : `Workflow ${name}: ${stepId} done`
  })
  takeOutput(scope, fx, run.id, stepId, output, reason)
}

export function runConditionStep(
  ctx: EngineContext,
  run: RunRow,
  stepId: string,
  step: Extract<WorkflowStep, { type: 'condition' }>
): void {
  writeTx(ctx, runOrigin(ctx.store.connection(), run, stepId), (scope, fx) => {
    const facts = readIssueMatchFacts(scope.db, run.issueUid)
    const matched = facts !== null && matchesCriteria(step.when, facts)
    completeSimpleStep(scope, fx, run, step, stepId, matched ? 'yes' : 'no', null)
  })
}

export function runNotifyStep(
  ctx: EngineContext,
  run: RunRow,
  stepId: string,
  step: Extract<WorkflowStep, { type: 'notify' }>
): void {
  writeTx(ctx, runOrigin(ctx.store.connection(), run, stepId), (scope, fx) => {
    const vars = templateVars(scope, run)
    const body = step.text
      ? renderTemplate(step.text, vars)
      : `${vars.workflowName}: ${vars.issue.id}`
    completeSimpleStep(scope, fx, run, step, stepId, 'next', null)
    fx.attention((port) => port.notify({ title: vars.workflowName, body, to: step.to }))
  })
}

function applyIssueAction(
  scope: IssueWriteScope,
  run: RunRow,
  step: Extract<WorkflowStep, { type: 'issue_action' }>,
  vars: TemplateVars
): string | undefined {
  const issue = requireIssue(scope.db, run.issueUid)
  if (step.comment) {
    addComment(scope, issue, renderTemplate(step.comment, vars), WORKFLOW_ACTOR)
    touchIssueRow(scope, issue)
  }
  if (step.set) {
    const { status, priority, kind, addLabels, removeLabels } = step.set
    const removed = new Set((removeLabels ?? []).map((name) => name.toLowerCase()))
    const names = [...issue.labels.map((label) => label.name), ...(addLabels ?? [])].filter(
      (name) => !removed.has(name.toLowerCase())
    )
    const relabel = addLabels !== undefined || removeLabels !== undefined
    updateIssue(
      scope,
      requireIssue(scope.db, issue.uid),
      {
        id: issue.id,
        ...(status
          ? { status, ...(status === 'canceled' ? { cancelReason: 'wont_do' as const } : {}) }
          : {}),
        ...(priority ? { priority } : {}),
        ...(kind ? { kind } : {}),
        ...(relabel ? { labels: names } : {})
      },
      WORKFLOW_ACTOR
    )
  }
  let filedUid: string | undefined
  if (step.file) {
    const identity = {
      displayName: run.projectKey,
      sourceRepoIds: readProject(scope.db, run.projectKey)?.sourceRepoIds ?? []
    }
    const created = createIssue(
      scope,
      run.projectKey,
      identity,
      {
        target: { project: run.projectKey },
        kind: step.file.kind,
        title: renderTemplate(step.file.title, vars),
        notDuplicate: true,
        ...(step.file.description
          ? { description: renderTemplate(step.file.description, vars) }
          : {}),
        ...(step.file.priority ? { priority: step.file.priority } : {}),
        ...(step.file.labels ? { labels: step.file.labels } : {})
      },
      WORKFLOW_ACTOR
    )
    if (created.kind !== 'created') {
      throw new IssuesError('conflict', 'A similar issue already exists')
    }
    filedUid = created.issue.uid
  }
  if (step.relate) {
    if (!filedUid) {
      throw new IssuesError('invalid_argument', 'Relate needs an issue filed by this step')
    }
    addRelation(
      scope,
      requireIssue(scope.db, issue.uid),
      step.relate.relation,
      requireIssue(scope.db, filedUid),
      WORKFLOW_ACTOR
    )
  }
  return filedUid
}

/**
 * Applies an issue action and records the step in one transaction, which is its idempotency
 * guarantee. A refused write rolls the action back to a savepoint and takes the `failed`
 * output with the message as `{{step.error}}`.
 */
export function runIssueActionStep(
  ctx: EngineContext,
  run: RunRow,
  stepId: string,
  step: Extract<WorkflowStep, { type: 'issue_action' }>
): void {
  writeTx(ctx, runOrigin(ctx.store.connection(), run, stepId), (scope, fx) => {
    const current = requireRun(scope.db, run.id)
    const vars = templateVars(scope, current)
    scope.db.exec(`SAVEPOINT ${ACTION_SAVEPOINT}`)
    try {
      const filedUid = applyIssueAction(scope, current, step, vars)
      scope.db.exec(`RELEASE SAVEPOINT ${ACTION_SAVEPOINT}`)
      completeSimpleStep(scope, fx, current, step, stepId, 'next', null, {
        filedIssueUid: filedUid
      })
    } catch (error) {
      if (!(error instanceof IssuesError)) {
        throw error
      }
      scope.db.exec(`ROLLBACK TO SAVEPOINT ${ACTION_SAVEPOINT}`)
      scope.db.exec(`RELEASE SAVEPOINT ${ACTION_SAVEPOINT}`)
      completeSimpleStep(scope, fx, current, step, stepId, 'failed', errorText(error))
    }
  })
}
