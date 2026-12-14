import { IssuesError } from '../../../shared/issues/issues-error'
import type { IssueActor } from '../../../shared/issues/issue-types'
import type { WorkflowEventKind } from '../../../shared/issues/workflows/workflow-run-types'
import type { IssueWriteScope } from '../issue-store'
import { proposedRevision } from './workflow-detail-views'
import {
  readDefinition,
  readWorkflow,
  workflowFromRow,
  type WorkflowRow
} from './workflow-definitions'
import type { TxEffects } from './workflow-engine-context'
import { insertEvent } from './workflow-run-rows'

type RevisionEventKind = Extract<
  WorkflowEventKind,
  | 'workflow-archived'
  | 'workflow-restored'
  | 'revision-proposed'
  | 'revision-accepted'
  | 'revision-rejected'
>

export function describeActor(actor: IssueActor): string {
  switch (actor.kind) {
    case 'human':
      return 'you'
    case 'agent':
      return actor.tool
    case 'unknown-agent':
      return 'an agent'
  }
}

export function conflict(message: string, reason: string): IssuesError {
  return new IssuesError('conflict', message, { reason })
}

export function slugFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 60)
  return slug || 'workflow'
}

/** Writes a workflow-level event: one that belongs to no issue and no run. */
export function workflowEvent(
  scope: IssueWriteScope,
  workflow: WorkflowRow,
  kind: RevisionEventKind,
  actor: IssueActor,
  summary: string
): void {
  insertEvent(scope, {
    projectKey: workflow.projectKey,
    issueUid: null,
    runId: null,
    workflowUid: workflow.uid,
    stepId: null,
    kind,
    actor,
    summary
  })
}

/** Marks the workflow's open proposal rejected, and takes its attention card down. */
export function rejectProposal(
  scope: IssueWriteScope,
  fx: TxEffects,
  workflow: WorkflowRow,
  reason: string,
  outcome: 'dismissed' | 'superseded' | 'ended'
): void {
  const open = proposedRevision(scope.db, workflow.uid)
  if (!open) {
    return
  }
  scope.db
    .prepare(
      "UPDATE workflow_revisions SET status = 'rejected', decided_at = ? WHERE workflow_uid = ? AND rev = ?"
    )
    .run(scope.now, workflow.uid, open.rev)
  const name = readDefinition(scope.db, workflow.uid, open.rev).name
  workflowEvent(
    scope,
    workflow,
    'revision-rejected',
    open.author,
    `Rev ${open.rev} of ${name} was rejected: ${reason}`
  )
  fx.attention((port) =>
    port.resolve(
      { kind: 'revision', workflowUid: workflow.uid, rev: open.rev, contentHash: open.contentHash },
      outcome
    )
  )
}

/** The project's workflows that are not archived, in list order. */
export function listedWorkflows(scope: IssueWriteScope, projectKey: string): WorkflowRow[] {
  return scope.db
    .prepare(
      'SELECT * FROM workflows WHERE project_key = ? AND archived_at IS NULL ORDER BY position, rowid'
    )
    .all(projectKey)
    .map(workflowFromRow)
}

function renumber(scope: IssueWriteScope, projectKey: string, order: WorkflowRow[]): void {
  order.forEach((workflow, index) => {
    scope.db
      .prepare('UPDATE workflows SET position = ?, updated_at = ? WHERE uid = ?')
      .run(index + 1, scope.now, workflow.uid)
  })
  scope.touch(projectKey)
}

/** Puts the named workflows first in that order; any others keep their relative order after them. */
export function reorderListed(scope: IssueWriteScope, projectKey: string, slugs: string[]): void {
  const listed = listedWorkflows(scope, projectKey)
  const requested = slugs.map((slug) => {
    const match = listed.find((workflow) => workflow.slug === slug)
    if (!match) {
      throw new IssuesError('invalid_argument', `No listed workflow named "${slug}"`)
    }
    return match
  })
  const rest = listed.filter((workflow) => !requested.includes(workflow))
  renumber(scope, projectKey, [...new Set(requested), ...rest])
}

/**
 * Removes a workflow from the list and remembers the workflow that was above it, so a restore
 * can put it back after that neighbour whatever order the list has by then.
 */
export function archiveListed(
  scope: IssueWriteScope,
  fx: TxEffects,
  workflow: WorkflowRow,
  name: string,
  actor: IssueActor
): void {
  const listed = listedWorkflows(scope, workflow.projectKey)
  const index = listed.findIndex((candidate) => candidate.uid === workflow.uid)
  const above = index > 0 ? listed[index - 1].uid : null
  rejectProposal(scope, fx, workflow, 'archived', 'ended')
  scope.db
    .prepare(
      'UPDATE workflows SET archived_at = ?, enabled = 0, archived_after_uid = ?, updated_at = ? WHERE uid = ?'
    )
    .run(scope.now, above, scope.now, workflow.uid)
  renumber(
    scope,
    workflow.projectKey,
    listed.filter((candidate) => candidate.uid !== workflow.uid)
  )
  workflowEvent(scope, workflow, 'workflow-archived', actor, `Workflow ${name} was archived`)
}

/**
 * Puts an archived workflow back, disabled, directly after the workflow it was listed under. When
 * that neighbour is archived too, its own neighbour is followed, and so on up to the top.
 */
export function restoreListed(
  scope: IssueWriteScope,
  workflow: WorkflowRow,
  name: string,
  actor: IssueActor
): void {
  const listed = listedWorkflows(scope, workflow.projectKey)
  const visited = new Set<string>([workflow.uid])
  let anchor = workflow.archivedAfterUid
  while (anchor !== null && !visited.has(anchor)) {
    visited.add(anchor)
    const neighbour = readWorkflow(scope.db, anchor)
    if (!neighbour || neighbour.archivedAt === null) {
      break
    }
    anchor = neighbour.archivedAfterUid
  }
  const at = anchor === null ? -1 : listed.findIndex((candidate) => candidate.uid === anchor)
  scope.db
    .prepare(
      'UPDATE workflows SET archived_at = NULL, enabled = 0, archived_after_uid = NULL, updated_at = ? WHERE uid = ?'
    )
    .run(scope.now, workflow.uid)
  const order = [...listed]
  order.splice(at + 1, 0, workflow)
  renumber(scope, workflow.projectKey, order)
  workflowEvent(scope, workflow, 'workflow-restored', actor, `Workflow ${name} was restored`)
}
