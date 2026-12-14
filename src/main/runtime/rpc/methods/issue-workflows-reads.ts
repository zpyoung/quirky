import type Database from '../../../sqlite/sync-database'
import { IssuesError } from '../../../../shared/issues/issues-error'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowDetail,
  type WorkflowEvent,
  type WorkflowSummary
} from '../../../../shared/issues/workflows/workflow-run-types'
import { matchesTrigger } from '../../../../shared/issues/workflows/workflow-trigger-match'
import { readIssueMatchFacts } from '../../../issues/issue-store'
import { loadIssue, readText } from '../../../issues/issues-row-mapping'
import { readDefinition, type WorkflowRow } from '../../../issues/workflows/workflow-definitions'
import {
  buildWorkflowDetail,
  buildWorkflowSummary,
  readRevision
} from '../../../issues/workflows/workflow-detail-views'
import { eventFromRow } from '../../../issues/workflows/workflow-run-views'

const DEFAULT_RECENT_EVENTS = 200

/** The Workflows list of the given projects: listed workflows by position, or the archived ones newest first. */
export function listWorkflowSummaries(
  db: Database.Database,
  projectKeys: string[],
  archived: boolean,
  now: number
): WorkflowSummary[] {
  const order = archived ? 'archived_at DESC, rowid DESC' : 'project_key, position'
  return db
    .prepare(
      `SELECT uid FROM workflows
       WHERE project_key IN (SELECT value FROM json_each(?))
         AND archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
       ORDER BY ${order}`
    )
    .all(JSON.stringify(projectKeys))
    .map((row) => buildWorkflowSummary(db, readText(row, 'uid'), now))
}

/** A workflow as it was at one of its revisions, whatever status that revision has now. */
export function workflowDetailAtRevision(
  db: Database.Database,
  workflowUid: string,
  rev: number,
  now: number
): WorkflowDetail {
  const revision = readRevision(db, workflowUid, rev)
  if (!revision) {
    throw new IssuesError('not_found', `Workflow has no revision ${rev}`)
  }
  return {
    ...buildWorkflowDetail(db, workflowUid, now),
    yaml: revision.yaml,
    definition: readDefinition(db, workflowUid, rev),
    problems: []
  }
}

/** The live revision a manual run would use; an archived workflow, or one with no live revision, cannot run. */
export function runnableRevision(workflow: WorkflowRow): number {
  if (workflow.archivedAt !== null || workflow.liveRev === null) {
    throw new IssuesError('invalid_argument', 'This workflow cannot be run', {
      reason: 'workflow_not_runnable'
    })
  }
  return workflow.liveRev
}

function hasInFlightRun(db: Database.Database, workflowUid: string, issueUid: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 AS present FROM workflow_runs
         WHERE workflow_uid = ? AND issue_uid = ? AND state IN (SELECT value FROM json_each(?))`
      )
      .get(workflowUid, issueUid, JSON.stringify(WORKFLOW_IN_FLIGHT_RUN_STATES)) !== undefined
  )
}

/**
 * The open issues the workflow's live trigger matches now that it has no run in flight for.
 * `workflowRev` names the revision the answer is about, so a later start can detect an edit.
 */
export function currentMatches(
  db: Database.Database,
  workflow: WorkflowRow,
  now: number
): { workflowRev: number; issues: string[] } {
  const workflowRev = runnableRevision(workflow)
  const { trigger } = readDefinition(db, workflow.uid, workflowRev)
  const issues: string[] = []
  const rows = db.prepare('SELECT uid FROM issues WHERE project_key = ?').all(workflow.projectKey)
  for (const row of rows) {
    const uid = readText(row, 'uid')
    const facts = readIssueMatchFacts(db, uid)
    if (
      !facts ||
      facts.status === 'done' ||
      facts.status === 'canceled' ||
      !(trigger.acceptAutomationFiled || facts.automationDepth === 0) ||
      !matchesTrigger(trigger, facts, now) ||
      hasInFlightRun(db, workflow.uid, uid)
    ) {
      continue
    }
    const issue = loadIssue(db, uid)
    if (issue) {
      issues.push(issue.id)
    }
  }
  return { workflowRev, issues }
}

/** Workflow events of the given projects, newest first, for the Recent list and its paging. */
export function recentWorkflowEvents(
  db: Database.Database,
  filter: {
    projectKeys: string[]
    workflowUid?: string
    issueUid?: string
    beforeEventId?: number
    limit?: number
  }
): WorkflowEvent[] {
  return db
    .prepare(
      `SELECT * FROM workflow_events
       WHERE project_key IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR workflow_uid = ?)
         AND (? IS NULL OR issue_uid = ?)
         AND (? IS NULL OR id < ?)
       ORDER BY id DESC LIMIT ?`
    )
    .all(
      JSON.stringify(filter.projectKeys),
      filter.workflowUid ?? null,
      filter.workflowUid ?? null,
      filter.issueUid ?? null,
      filter.issueUid ?? null,
      filter.beforeEventId ?? null,
      filter.beforeEventId ?? null,
      filter.limit ?? DEFAULT_RECENT_EVENTS
    )
    .map((row) => eventFromRow(db, row))
}
