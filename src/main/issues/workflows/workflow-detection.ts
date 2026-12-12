import type Database from '../../sqlite/sync-database'
import { issuePriorityRank, type IssueActor } from '../../../shared/issues/issue-types'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type IssueMatchFacts
} from '../../../shared/issues/workflows/workflow-run-types'
import { matchesTrigger } from '../../../shared/issues/workflows/workflow-trigger-match'
import { MAX_CHAIN_DEPTH, WORKFLOW_ACTOR, isPaused } from './workflow-engine-context'
import type { IssueChange, IssueWriteScope } from '../issue-store'
import { parseActor, readNumber, readText } from '../issues-row-mapping'
import { guardTargetFor, insertGuard } from './workflow-branch-guard'
import { workflowNameAt, type LiveWorkflow } from './workflow-definitions'
import { addHold } from './workflow-holds'
import { insertRun } from './workflow-run-create'
import { insertEvent, requireRun } from './workflow-run-rows'
import type { IssueReservation } from './workflow-reservations'

export type MatchOutcome = 'run' | 'skipped' | 'not-applicable' | 'existing-run'

export type DetectionDeps = {
  /** Enabled, not archived, in position order, live revision only. */
  liveWorkflows(projectKey: string): LiveWorkflow[]
  reservationOf(db: Database.Database, issueUid: string, now: number): IssueReservation | null
}

const NOT_APPLICABLE_TEXT = "Filed by automation, so workflows don't apply"

/** A short phrase for what changed on the issue to make it match. */
export function describeChange(before: IssueMatchFacts | null, after: IssueMatchFacts): string {
  if (!before) {
    return 'issue filed'
  }
  const parts: string[] = []
  if (before.priority !== after.priority) {
    const raised = issuePriorityRank(after.priority) < issuePriorityRank(before.priority)
    parts.push(`priority ${raised ? 'raised' : 'lowered'} to ${after.priority}`)
  }
  if (before.status !== after.status) {
    parts.push(`status changed to ${after.status}`)
  }
  if (before.kind !== after.kind) {
    parts.push(`kind changed to ${after.kind}`)
  }
  for (const label of after.labels.filter((name) => !before.labels.includes(name))) {
    parts.push(`label ${label} added`)
  }
  for (const label of before.labels.filter((name) => !after.labels.includes(name))) {
    parts.push(`label ${label} removed`)
  }
  if (before.locationPath !== after.locationPath) {
    parts.push('location changed')
  }
  return parts.length > 0 ? parts.join(', ') : 'issue now matches'
}

function hasAutomaticRun(db: Database.Database, workflowUid: string, issueUid: string): boolean {
  return (
    db
      .prepare(
        "SELECT 1 AS present FROM workflow_runs WHERE workflow_uid = ? AND issue_uid = ? AND origin = 'automatic'"
      )
      .get(workflowUid, issueUid) !== undefined
  )
}

function claimBlock(
  scope: IssueWriteScope,
  after: IssueMatchFacts,
  deps: DetectionDeps,
  claimedBy: string | null
): string | null {
  if (claimedBy) {
    return `claimed by ${claimedBy}`
  }
  const inFlight = scope.db
    .prepare(
      `SELECT workflow_uid, workflow_rev FROM workflow_runs
       WHERE issue_uid = ? AND claiming = 1 AND state IN (SELECT value FROM json_each(?))`
    )
    .get(after.uid, JSON.stringify(WORKFLOW_IN_FLIGHT_RUN_STATES))
  if (inFlight) {
    const name = workflowNameAt(
      scope.db,
      readText(inFlight, 'workflow_uid'),
      readNumber(inFlight, 'workflow_rev')
    )
    return `already being worked by ${name}`
  }
  if (deps.reservationOf(scope.db, after.uid, scope.now)) {
    return 'already being worked by your session'
  }
  if (after.status === 'in_progress' && after.workedByKind !== null) {
    return 'already being worked by your session'
  }
  return null
}

function filedByOf(db: Database.Database, issueUid: string): IssueActor {
  const row = db.prepare('SELECT filed_by_json FROM issues WHERE uid = ?').get(issueUid)
  return row ? parseActor(readText(row, 'filed_by_json')) : WORKFLOW_ACTOR
}

/**
 * Steps 3 to 7 of detection for one workflow that has just started matching: the automation
 * guard, the automatic-run check, claim exclusivity, then the run with every hold that applies.
 * `claimedBy` is the name of an earlier claiming workflow that took the issue in this pass.
 */
export function considerMatch(
  scope: IssueWriteScope,
  workflow: LiveWorkflow,
  change: IssueChange,
  deps: DetectionDeps,
  claimedBy: string | null,
  why: string
): { outcome: MatchOutcome; runId: string | null } {
  const { definition } = workflow
  const { after } = change
  const event = {
    projectKey: after.projectKey,
    issueUid: after.uid,
    runId: null,
    workflowUid: workflow.uid,
    stepId: null,
    actor: WORKFLOW_ACTOR
  }
  if (after.automationDepth > 0 && !definition.trigger.acceptAutomationFiled) {
    insertEvent(scope, {
      ...event,
      kind: 'not-applicable',
      summary: NOT_APPLICABLE_TEXT,
      data: { workflow: definition.name }
    })
    return { outcome: 'not-applicable', runId: null }
  }
  if (hasAutomaticRun(scope.db, workflow.uid, after.uid)) {
    return { outcome: 'existing-run', runId: null }
  }
  if (definition.claimsIssue) {
    const reason = claimBlock(scope, after, deps, claimedBy)
    if (reason) {
      insertEvent(scope, {
        ...event,
        kind: 'skipped',
        summary: `Skipped: ${reason}`,
        data: { workflow: definition.name, reason }
      })
      return { outcome: 'skipped', runId: null }
    }
  }
  const runId = insertRun(scope, {
    workflowUid: workflow.uid,
    workflowRev: workflow.rev,
    projectKey: after.projectKey,
    definition,
    issueUid: after.uid,
    origin: 'automatic',
    startedBy: WORKFLOW_ACTOR
  })
  insertEvent(scope, {
    ...event,
    runId,
    kind: 'matched',
    summary: `Workflow ${definition.name} matched: ${why}`,
    data: { workflow: definition.name }
  })
  applyCreationHolds(scope, runId, workflow, after)
  return { outcome: 'run', runId }
}

/** Adds every hold a new run starts with: chain depth, the pauses, and the filing branch's guard. */
export function applyCreationHolds(
  scope: IssueWriteScope,
  runId: string,
  workflow: Pick<LiveWorkflow, 'pausedReason'>,
  after: Pick<IssueMatchFacts, 'uid' | 'projectKey' | 'automationDepth'>
): void {
  const run = requireRun(scope.db, runId)
  if (after.automationDepth > MAX_CHAIN_DEPTH) {
    addHold(
      scope,
      run,
      'chain-depth',
      `Chain depth ${after.automationDepth} is over the limit of ${MAX_CHAIN_DEPTH}`
    )
  }
  if (isPaused(scope.db)) {
    addHold(scope, run, 'paused', 'Issue automation is paused')
  }
  if (workflow.pausedReason !== null) {
    addHold(scope, run, 'workflow-paused', 'Paused after 3 failures')
  }
  const target = guardTargetFor(filedByOf(scope.db, after.uid), after.projectKey)
  if (target) {
    insertGuard(scope, runId, target)
    addHold(scope, run, 'branch', `Waiting for branch ${target.branch} to merge`)
  }
}

/**
 * Matches one issue change against `workflows` in position order. A workflow starts a run only
 * when the issue goes from not matching to matching, evaluated at `at`.
 */
export function matchChange(
  scope: IssueWriteScope,
  change: IssueChange,
  workflows: LiveWorkflow[],
  deps: DetectionDeps,
  at: number
): void {
  let claimedBy: string | null = null
  for (const workflow of workflows) {
    const { trigger } = workflow.definition
    const matchedBefore = change.before !== null && matchesTrigger(trigger, change.before, at)
    if (matchedBefore || !matchesTrigger(trigger, change.after, at)) {
      continue
    }
    const { outcome } = considerMatch(
      scope,
      workflow,
      change,
      deps,
      claimedBy,
      describeChange(change.before, change.after)
    )
    if (outcome === 'run' && workflow.definition.claimsIssue) {
      claimedBy = workflow.definition.name
    }
  }
}

/**
 * The after-write hook. Runs inside the write's own transaction, reads only the database and
 * parsed definitions, and never touches a launcher. An engine change to an existing issue never
 * matches; an issue the engine files does.
 */
export function detectMatches(
  scope: IssueWriteScope,
  changes: IssueChange[],
  deps: DetectionDeps
): void {
  for (const change of changes) {
    if (scope.origin.kind === 'workflow' && change.before !== null) {
      continue
    }
    matchChange(scope, change, deps.liveWorkflows(change.after.projectKey), deps, scope.now)
  }
}
