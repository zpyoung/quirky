import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { IssuesError } from '../../../shared/issues/issues-error'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'
import { parseWorkflowYaml } from '../../../shared/issues/workflows/workflow-yaml'
import { readNumber, readNumberOrNull, readText, readTextOrNull } from '../issues-row-mapping'

export type WorkflowRow = {
  uid: string
  projectKey: string
  slug: string
  position: number
  enabled: boolean
  pausedReason: 'failures' | null
  consecutiveFailures: number
  liveRev: number | null
  armedAt: number | null
  archivedAt: number | null
  fileState: 'ok' | 'invalid' | 'missing'
  fileProblemsJson: string | null
  materializedHash: string | null
  archivedAfterUid: string | null
  createdAt: number
  updatedAt: number
}

/** A workflow that is enabled, not archived, and has a live revision, with that revision's definition. */
export type LiveWorkflow = {
  uid: string
  projectKey: string
  slug: string
  position: number
  rev: number
  definition: WorkflowDefinition
  armedAt: number | null
  pausedReason: 'failures' | null
}

const cachesByDatabase = new WeakMap<Database.Database, Map<string, WorkflowDefinition>>()

export function workflowFromRow(row: SqliteRow): WorkflowRow {
  const fileState = readText(row, 'file_state')
  return {
    uid: readText(row, 'uid'),
    projectKey: readText(row, 'project_key'),
    slug: readText(row, 'slug'),
    position: readNumber(row, 'position'),
    enabled: readNumber(row, 'enabled') === 1,
    pausedReason: readTextOrNull(row, 'paused_reason') === 'failures' ? 'failures' : null,
    consecutiveFailures: readNumber(row, 'consecutive_failures'),
    liveRev: readNumberOrNull(row, 'live_rev'),
    armedAt: readNumberOrNull(row, 'armed_at'),
    archivedAt: readNumberOrNull(row, 'archived_at'),
    fileState: fileState === 'invalid' || fileState === 'missing' ? fileState : 'ok',
    fileProblemsJson: readTextOrNull(row, 'file_problems_json'),
    materializedHash: readTextOrNull(row, 'materialized_hash'),
    archivedAfterUid: readTextOrNull(row, 'archived_after_uid'),
    createdAt: readNumber(row, 'created_at'),
    updatedAt: readNumber(row, 'updated_at')
  }
}

export function readWorkflow(db: Database.Database, uid: string): WorkflowRow | null {
  const row = db.prepare('SELECT * FROM workflows WHERE uid = ?').get(uid)
  return row ? workflowFromRow(row) : null
}

export function requireWorkflow(db: Database.Database, uid: string): WorkflowRow {
  const workflow = readWorkflow(db, uid)
  if (!workflow) {
    throw new IssuesError('not_found', 'Workflow not found')
  }
  return workflow
}

export function readWorkflowBySlug(
  db: Database.Database,
  projectKey: string,
  slug: string
): WorkflowRow | null {
  const row = db
    .prepare('SELECT * FROM workflows WHERE project_key = ? AND slug = ?')
    .get(projectKey, slug)
  return row ? workflowFromRow(row) : null
}

/** The definition a run walks: revisions are immutable, so a read is cached per database. */
export function readDefinition(
  db: Database.Database,
  workflowUid: string,
  rev: number
): WorkflowDefinition {
  let cache = cachesByDatabase.get(db)
  if (!cache) {
    cache = new Map()
    cachesByDatabase.set(db, cache)
  }
  const key = `${workflowUid}@${rev}`
  const cached = cache.get(key)
  if (cached) {
    return cached
  }
  const row = db
    .prepare(
      `SELECT r.yaml AS yaml, w.slug AS slug FROM workflow_revisions r
       JOIN workflows w ON w.uid = r.workflow_uid
       WHERE r.workflow_uid = ? AND r.rev = ?`
    )
    .get(workflowUid, rev)
  if (!row) {
    throw new IssuesError('not_found', 'Workflow revision not found')
  }
  const { definition } = parseWorkflowYaml(readText(row, 'slug'), readText(row, 'yaml'))
  if (!definition) {
    throw new Error(`Stored revision ${rev} of workflow ${workflowUid} cannot be read`)
  }
  cache.set(key, definition)
  return definition
}

export function liveWorkflows(db: Database.Database, projectKey: string): LiveWorkflow[] {
  return db
    .prepare(
      `SELECT * FROM workflows
       WHERE project_key = ? AND enabled = 1 AND archived_at IS NULL AND live_rev IS NOT NULL
       ORDER BY position`
    )
    .all(projectKey)
    .map(workflowFromRow)
    .map((workflow) => toLive(db, workflow, workflow.liveRev ?? 0))
}

export function toLive(db: Database.Database, workflow: WorkflowRow, rev: number): LiveWorkflow {
  return {
    uid: workflow.uid,
    projectKey: workflow.projectKey,
    slug: workflow.slug,
    position: workflow.position,
    rev,
    definition: readDefinition(db, workflow.uid, rev),
    armedAt: workflow.armedAt,
    pausedReason: workflow.pausedReason
  }
}

/** The workflow's display name at a revision, for sentences that name it. */
export function workflowNameAt(db: Database.Database, workflowUid: string, rev: number): string {
  return readDefinition(db, workflowUid, rev).name
}
