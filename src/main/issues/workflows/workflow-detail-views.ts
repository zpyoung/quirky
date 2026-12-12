import { z } from 'zod'
import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { IssuesError } from '../../../shared/issues/issues-error'
import type { IssueActor } from '../../../shared/issues/issue-types'
import type {
  WorkflowDetail,
  WorkflowSummary
} from '../../../shared/issues/workflows/workflow-run-types'
import { matchesTrigger } from '../../../shared/issues/workflows/workflow-trigger-match'
import type {
  IssueCriteria,
  WorkflowProblem,
  WorkflowProblemCode,
  WorkflowTrigger
} from '../../../shared/issues/workflows/workflow-types'
import { readIssueMatchFacts } from '../issue-store'
import { parseActor, readNumber, readText } from '../issues-row-mapping'
import { readDefinition, requireWorkflow, type WorkflowRow } from './workflow-definitions'
import { SLOT_STEP_KINDS, SLOT_STEP_STATES } from './workflow-run-rows'

export type RevisionRow = {
  workflowUid: string
  rev: number
  status: 'live' | 'superseded' | 'proposed' | 'rejected'
  yaml: string
  contentHash: string
  source: 'editor' | 'cli' | 'file' | 'template'
  author: IssueActor
  proposesEnable: boolean
  createdAt: number
}

const PROBLEM_CODES: readonly WorkflowProblemCode[] = [
  'invalid_id',
  'yaml_syntax',
  'yaml_not_mapping',
  'schema',
  'unknown_step',
  'unknown_action',
  'cycle',
  'no_path_to_end',
  'unreachable_step',
  'also_runs_starts_work',
  'pipeline_not_found',
  'pipeline_invalid',
  'pipeline_needs_git',
  'repo_required',
  'repo_not_found',
  'workstream_not_found',
  'bot_not_found',
  'bots_unavailable',
  'unknown_template_token'
]

const ProblemSchema = z.object({
  code: z.custom<WorkflowProblemCode>(
    (value) => typeof value === 'string' && PROBLEM_CODES.some((code) => code === value)
  ),
  message: z.string(),
  stepId: z.string().optional(),
  field: z.string().optional(),
  line: z.number().optional(),
  column: z.number().optional()
})

function oneOf<T extends string>(values: readonly T[], value: string): T {
  const match = values.find((candidate) => candidate === value)
  if (match === undefined) {
    throw new Error(`Unknown workflow revision value ${value}`)
  }
  return match
}

export function revisionFromRow(row: SqliteRow): RevisionRow {
  return {
    workflowUid: readText(row, 'workflow_uid'),
    rev: readNumber(row, 'rev'),
    status: oneOf(['live', 'superseded', 'proposed', 'rejected'] as const, readText(row, 'status')),
    yaml: readText(row, 'yaml'),
    contentHash: readText(row, 'content_hash'),
    source: oneOf(['editor', 'cli', 'file', 'template'] as const, readText(row, 'source')),
    author: parseActor(readText(row, 'author_json')),
    proposesEnable: readNumber(row, 'proposes_enable') === 1,
    createdAt: readNumber(row, 'created_at')
  }
}

export function readRevision(
  db: Database.Database,
  workflowUid: string,
  rev: number
): RevisionRow | null {
  const row = db
    .prepare('SELECT * FROM workflow_revisions WHERE workflow_uid = ? AND rev = ?')
    .get(workflowUid, rev)
  return row ? revisionFromRow(row) : null
}

export function newestRevision(db: Database.Database, workflowUid: string): RevisionRow | null {
  const row = db
    .prepare('SELECT * FROM workflow_revisions WHERE workflow_uid = ? ORDER BY rev DESC LIMIT 1')
    .get(workflowUid)
  return row ? revisionFromRow(row) : null
}

function storedRevisions(
  db: Database.Database,
  workflowUid: string
): { rev: number; status: RevisionRow['status'] }[] {
  return db
    .prepare('SELECT * FROM workflow_revisions WHERE workflow_uid = ? ORDER BY rev')
    .all(workflowUid)
    .map((row) => {
      const { rev, status } = revisionFromRow(row)
      return { rev, status }
    })
}

export function proposedRevision(db: Database.Database, workflowUid: string): RevisionRow | null {
  const row = db
    .prepare("SELECT * FROM workflow_revisions WHERE workflow_uid = ? AND status = 'proposed'")
    .get(workflowUid)
  return row ? revisionFromRow(row) : null
}

function criteriaSummary(criteria: IssueCriteria): string[] {
  return [
    ...(criteria.kind ? [criteria.kind.join(' or ')] : []),
    ...(criteria.priority ? [criteria.priority.join(' or ')] : []),
    ...(criteria.status ? [`status ${criteria.status.join(' or ')}`] : []),
    ...(criteria.labelsAny ? [`labelled ${criteria.labelsAny.join(' or ')}`] : []),
    ...(criteria.labelsAll ? [`labelled ${criteria.labelsAll.join(' and ')}`] : []),
    ...(criteria.labelsNone ? [`not labelled ${criteria.labelsNone.join(' or ')}`] : []),
    ...(criteria.filedBy ? [`filed by ${criteria.filedBy.join(' or ')}`] : []),
    ...(criteria.location ? [criteria.location] : [])
  ]
}

/** One line for the trigger, as the Workflows list shows it. */
export function summarizeTrigger(trigger: WorkflowTrigger): string {
  const parts = [
    ...criteriaSummary(trigger.match),
    ...(trigger.untouchedDays ? [`untouched ${trigger.untouchedDays} days`] : []),
    ...(trigger.inStatusDays ? [`in status ${trigger.inStatusDays} days`] : [])
  ]
  return parts.length > 0 ? parts.join(' · ') : 'any issue'
}

function activeCount(db: Database.Database, workflowUid: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE r.workflow_uid = ? AND s.state IN (SELECT value FROM json_each(?))
         AND s.kind IN (SELECT value FROM json_each(?))`
    )
    .get(workflowUid, JSON.stringify(SLOT_STEP_STATES), JSON.stringify(SLOT_STEP_KINDS))
  return row ? readNumber(row, 'total') : 0
}

function matchesToday(
  db: Database.Database,
  workflow: WorkflowRow,
  trigger: WorkflowTrigger,
  now: number
): number {
  let count = 0
  const rows = db.prepare('SELECT uid FROM issues WHERE project_key = ?').all(workflow.projectKey)
  for (const row of rows) {
    const facts = readIssueMatchFacts(db, readText(row, 'uid'))
    const automationOk =
      facts !== null && (trigger.acceptAutomationFiled || facts.automationDepth === 0)
    count += facts && automationOk && matchesTrigger(trigger, facts, now) ? 1 : 0
  }
  return count
}

function problemsOf(workflow: WorkflowRow): WorkflowProblem[] {
  return workflow.fileProblemsJson
    ? z.array(ProblemSchema).parse(JSON.parse(workflow.fileProblemsJson))
    : []
}

/** The Workflows-list row for one workflow: its live revision's settings and its live counts. */
export function buildWorkflowSummary(
  db: Database.Database,
  workflowUid: string,
  now: number
): WorkflowSummary {
  const workflow = requireWorkflow(db, workflowUid)
  const shown = workflow.liveRev ?? newestRevision(db, workflowUid)?.rev
  if (shown === undefined) {
    throw new IssuesError('not_found', 'Workflow has no revisions')
  }
  const definition = readDefinition(db, workflowUid, shown)
  return {
    uid: workflow.uid,
    slug: workflow.slug,
    name: definition.name,
    position: workflow.position,
    enabled: workflow.enabled,
    archivedAt: workflow.archivedAt,
    pausedReason: workflow.pausedReason,
    claimsIssue: definition.claimsIssue,
    approval: definition.approval,
    maxActive: definition.maxActive,
    active: activeCount(db, workflowUid),
    liveRev: workflow.liveRev,
    proposedRev: proposedRevision(db, workflowUid)?.rev ?? null,
    fileState: workflow.fileState,
    matchesToday: matchesToday(db, workflow, definition.trigger, now),
    triggerSummary: summarizeTrigger(definition.trigger)
  }
}

/** The editor's view of a workflow: its live text and definition, file problems, and any proposal. */
export function buildWorkflowDetail(
  db: Database.Database,
  workflowUid: string,
  now: number
): WorkflowDetail {
  const summary = buildWorkflowSummary(db, workflowUid, now)
  const workflow = requireWorkflow(db, workflowUid)
  const shown = workflow.liveRev ?? newestRevision(db, workflowUid)?.rev ?? 0
  const live = readRevision(db, workflowUid, shown)
  const proposal = proposedRevision(db, workflowUid)
  return {
    ...summary,
    revisions: storedRevisions(db, workflowUid),
    yaml: live?.yaml ?? '',
    definition: readDefinition(db, workflowUid, shown),
    problems: problemsOf(workflow),
    proposed: proposal
      ? {
          rev: proposal.rev,
          yaml: proposal.yaml,
          contentHash: proposal.contentHash,
          author: proposal.author,
          proposesEnable: proposal.proposesEnable,
          createdAt: proposal.createdAt
        }
      : null
  }
}
