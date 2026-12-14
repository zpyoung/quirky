import { matchesTrigger } from './workflow-trigger-match'
import type { IssueWriteScope } from '../issue-store'
import { readIssueMatchFacts } from '../issue-store'
import { readNumber, readText } from '../issues-row-mapping'
import { DAY_MS } from './workflow-engine-context'
import { considerMatch, type DetectionDeps } from './workflow-detection'
import type { LiveWorkflow } from './workflow-definitions'

type TimeCondition = {
  name: 'untouched' | 'in_status'
  days: number
  basisSql: string
  phrase: string
}

function conditionsOf(workflow: LiveWorkflow): TimeCondition[] {
  const { untouchedDays, inStatusDays } = workflow.definition.trigger
  return [
    ...(untouchedDays !== undefined
      ? [
          {
            name: 'untouched' as const,
            days: untouchedDays,
            basisSql: 'COALESCE(last_external_touch_at, last_touched_at)',
            phrase: `untouched for ${untouchedDays} days`
          }
        ]
      : []),
    ...(inStatusDays !== undefined
      ? [
          {
            name: 'in_status' as const,
            days: inStatusDays,
            basisSql: 'COALESCE(status_changed_at, created_at)',
            phrase: `in its status for ${inStatusDays} days`
          }
        ]
      : [])
  ]
}

/**
 * Finds issues that crossed a time condition since their workflow was armed and treats each
 * crossing as a new match, exactly once. A crossing is consumed whatever came of it, so a
 * skipped match is not looked at again; a new touch gives a new basis and so a new crossing.
 * Returns the number of crossings consumed.
 */
export function detectTimeCrossings(scope: IssueWriteScope, deps: DetectionDeps): number {
  const projectKeys = scope.db
    .prepare(
      `SELECT DISTINCT project_key FROM workflows
       WHERE project_permitted(project_key) AND enabled = 1 AND archived_at IS NULL AND live_rev IS NOT NULL`
    )
    .all()
    .map((row) => readText(row, 'project_key'))
  let consumed = 0
  for (const projectKey of projectKeys) {
    for (const workflow of deps.liveWorkflows(projectKey)) {
      if (workflow.armedAt === null) {
        continue
      }
      for (const condition of conditionsOf(workflow)) {
        consumed += consumeCrossings(scope, deps, workflow, condition)
      }
    }
  }
  return consumed
}

function consumeCrossings(
  scope: IssueWriteScope,
  deps: DetectionDeps,
  workflow: LiveWorkflow,
  condition: TimeCondition
): number {
  const offset = condition.days * DAY_MS
  const candidates = scope.db
    .prepare(
      `SELECT uid, basis FROM (
         SELECT uid, ${condition.basisSql} AS basis FROM issues WHERE project_key = ?
       ) WHERE basis + ? > ? AND basis + ? <= ?`
    )
    .all(workflow.projectKey, offset, workflow.armedAt ?? 0, offset, scope.now)
  let consumed = 0
  for (const candidate of candidates) {
    const uid = readText(candidate, 'uid')
    const basis = readNumber(candidate, 'basis')
    const seen = scope.db
      .prepare(
        `SELECT 1 AS present FROM workflow_time_crossings
         WHERE workflow_uid = ? AND issue_uid = ? AND condition = ? AND basis_at = ?`
      )
      .get(workflow.uid, uid, condition.name, basis)
    if (seen) {
      continue
    }
    const facts = readIssueMatchFacts(scope.db, uid)
    if (!facts || !matchesTrigger(workflow.definition.trigger, facts, scope.now)) {
      continue
    }
    const { outcome } = considerMatch(
      scope,
      workflow,
      { uid, before: null, after: facts },
      deps,
      null,
      condition.phrase
    )
    scope.db
      .prepare(
        `INSERT INTO workflow_time_crossings (workflow_uid, issue_uid, condition, basis_at, consumed_at, outcome)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(workflow.uid, uid, condition.name, basis, scope.now, outcome)
    consumed += 1
  }
  return consumed
}
