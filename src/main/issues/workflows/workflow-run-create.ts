import type { IssueActor } from '../../../shared/issues/issue-types'
import type { PinnedPlan } from '../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'
import type { IssueWriteScope } from '../issue-store'
import { newId } from './workflow-engine-context'

export type NewRun = {
  workflowUid: string
  workflowRev: number
  projectKey: string
  definition: WorkflowDefinition
  issueUid: string
  origin: 'automatic' | 'manual'
  startedBy: IssueActor
  /** A manual run approved one start-work step in advance, with the plan it previewed. */
  preapproved?: { stepId: string; plan: PinnedPlan } | null
}

/**
 * Inserts a run at its first step in state `advancing`. The unique indexes on
 * `workflow_runs` are what make a second automatic run, or a second claiming run in flight,
 * impossible, so a violation surfaces here as a thrown error.
 */
export function insertRun(scope: IssueWriteScope, input: NewRun): string {
  const id = newId('wfr')
  scope.db
    .prepare(
      `INSERT INTO workflow_runs (id, workflow_uid, workflow_rev, project_key, issue_uid, origin,
         claiming, state, cursor_step_id, preapproved_step_id, preapproved_plan_json, started_by_json,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'advancing', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.workflowUid,
      input.workflowRev,
      input.projectKey,
      input.issueUid,
      input.origin,
      input.definition.claimsIssue ? 1 : 0,
      input.definition.start,
      input.preapproved?.stepId ?? null,
      input.preapproved ? JSON.stringify(input.preapproved.plan) : null,
      JSON.stringify(input.startedBy),
      scope.now,
      scope.now
    )
  scope.touch(input.projectKey)
  return id
}
