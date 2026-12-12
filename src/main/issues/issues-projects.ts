import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { IssuesError } from '../../shared/issues/issues-error'
import {
  deriveIssuePrefix,
  formatDecisionId,
  formatIssueId,
  nextFreePrefix
} from '../../shared/issues/issue-ids'
import {
  ISSUE_DEFAULT_STALE_DAYS,
  type IssueProjectSettings
} from '../../shared/issues/issue-types'
import type { IssueWriteScope } from './issue-store'
import type { ProjectKeyRemap, StoredProjectKeys } from './issue-project-resolution'
import { parseStringArray, readNumber, readNumberOrNull, readText } from './issues-row-mapping'

export type ProjectRow = {
  projectKey: string
  prefix: string
  staleDays: number
  triageSeenAt: number | null
  nextIssueSeq: number
  nextDecisionSeq: number
  sourceRepoIds: string[]
}

const PROJECT_COLUMNS =
  'project_key, prefix, stale_days, triage_seen_at, next_issue_seq, next_decision_seq, source_repo_ids_json'

const RESERVED_PREFIXES: ReadonlySet<string> = new Set(['BUG'])
const PREFIX_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/

export function readProject(db: Database.Database, projectKey: string): ProjectRow | undefined {
  const row = db
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE project_key = ?`)
    .get(projectKey)
  return row ? projectFromRow(row) : undefined
}

export function readProjects(db: Database.Database, projectKeys?: string[]): ProjectRow[] {
  const rows = db
    .prepare(
      `SELECT ${PROJECT_COLUMNS} FROM projects
       WHERE ? IS NULL OR project_key IN (SELECT value FROM json_each(?))
       ORDER BY project_key`
    )
    .all(
      projectKeys ? JSON.stringify(projectKeys) : null,
      projectKeys ? JSON.stringify(projectKeys) : null
    )
  return rows.map(projectFromRow)
}

function projectFromRow(row: SqliteRow): ProjectRow {
  return {
    projectKey: readText(row, 'project_key'),
    prefix: readText(row, 'prefix'),
    staleDays: readNumber(row, 'stale_days'),
    triageSeenAt: readNumberOrNull(row, 'triage_seen_at'),
    nextIssueSeq: readNumber(row, 'next_issue_seq'),
    nextDecisionSeq: readNumber(row, 'next_decision_seq'),
    sourceRepoIds: parseStringArray(readText(row, 'source_repo_ids_json'))
  }
}

export function storedProjectKeys(db: Database.Database): StoredProjectKeys {
  const aliases = new Map<string, string>()
  for (const row of db.prepare('SELECT old_key, project_key FROM project_key_aliases').all()) {
    aliases.set(readText(row, 'old_key'), readText(row, 'project_key'))
  }
  return { keys: new Set(readProjects(db).map((project) => project.projectKey)), aliases }
}

export type ProjectIdentity = { displayName: string; sourceRepoIds: string[] }

/** Creates the project row on first use, assigning a profile-unique default prefix. */
export function ensureProject(
  scope: IssueWriteScope,
  projectKey: string,
  identity: ProjectIdentity
): ProjectRow {
  const existing = readProject(scope.db, projectKey)
  if (existing) {
    return existing
  }
  const taken = new Set([
    ...RESERVED_PREFIXES,
    ...readProjects(scope.db).map((project) => project.prefix)
  ])
  const prefix = nextFreePrefix(deriveIssuePrefix(identity.displayName), taken)
  scope.db
    .prepare(
      `INSERT INTO projects (project_key, prefix, stale_days, source_repo_ids_json) VALUES (?, ?, ?, ?)`
    )
    .run(projectKey, prefix, ISSUE_DEFAULT_STALE_DAYS, JSON.stringify(identity.sourceRepoIds))
  scope.touch(projectKey)
  const created = readProject(scope.db, projectKey)
  if (!created) {
    throw new Error(`Project ${projectKey} vanished inside its transaction`)
  }
  return created
}

export function takeIssueNumber(scope: IssueWriteScope, projectKey: string): number {
  const row = scope.db
    .prepare(
      'UPDATE projects SET next_issue_seq = next_issue_seq + 1 WHERE project_key = ? RETURNING next_issue_seq'
    )
    .get(projectKey)
  if (!row) {
    throw new Error(`Project ${projectKey} has no row`)
  }
  return readNumber(row, 'next_issue_seq') - 1
}

export function takeDecisionNumber(scope: IssueWriteScope, projectKey: string): number {
  const row = scope.db
    .prepare(
      'UPDATE projects SET next_decision_seq = next_decision_seq + 1 WHERE project_key = ? RETURNING next_decision_seq'
    )
    .get(projectKey)
  if (!row) {
    throw new Error(`Project ${projectKey} has no row`)
  }
  return readNumber(row, 'next_decision_seq') - 1
}

export function settingsFor(project: ProjectRow): IssueProjectSettings {
  return {
    projectKey: project.projectKey,
    prefix: project.prefix,
    staleDays: project.staleDays,
    triageSeenAt: project.triageSeenAt
  }
}

/**
 * Applies a prefix and/or stale-days change. A renamed prefix keeps every old display id
 * resolving by recording it as an alias of its issue or decision.
 */
export function applySettings(
  scope: IssueWriteScope,
  project: ProjectRow,
  change: { prefix?: string; staleDays?: number }
): ProjectRow {
  const { db } = scope
  let changed = false
  if (change.prefix !== undefined && change.prefix !== project.prefix) {
    if (!PREFIX_PATTERN.test(change.prefix)) {
      throw new IssuesError('invalid_argument', 'Prefix must be 2-6 uppercase letters or digits')
    }
    if (RESERVED_PREFIXES.has(change.prefix)) {
      throw new IssuesError('invalid_argument', `${change.prefix} is reserved for legacy ids`)
    }
    const holder = db
      .prepare('SELECT project_key FROM projects WHERE prefix = ? AND project_key <> ?')
      .get(change.prefix, project.projectKey)
    if (holder) {
      throw new IssuesError(
        'conflict',
        `Prefix ${change.prefix} is already used by another project`,
        {
          projectKey: readText(holder, 'project_key')
        }
      )
    }
    recordDisplayIdsAsAliases(scope, project)
    db.prepare('UPDATE projects SET prefix = ? WHERE project_key = ?').run(
      change.prefix,
      project.projectKey
    )
    changed = true
  }
  if (change.staleDays !== undefined && change.staleDays !== project.staleDays) {
    db.prepare('UPDATE projects SET stale_days = ? WHERE project_key = ?').run(
      change.staleDays,
      project.projectKey
    )
    changed = true
  }
  if (changed) {
    scope.touch(project.projectKey)
  }
  return readProject(db, project.projectKey) ?? project
}

function recordDisplayIdsAsAliases(scope: IssueWriteScope, project: ProjectRow): void {
  const insert = scope.db.prepare(
    'INSERT OR IGNORE INTO aliases (project_key, alias, subject_uid) VALUES (?, ?, ?)'
  )
  for (const row of scope.db
    .prepare('SELECT uid, number FROM issues WHERE project_key = ?')
    .all(project.projectKey)) {
    insert.run(
      project.projectKey,
      formatIssueId(project.prefix, readNumber(row, 'number')),
      readText(row, 'uid')
    )
  }
  for (const row of scope.db
    .prepare('SELECT uid, number FROM decisions WHERE project_key = ?')
    .all(project.projectKey)) {
    insert.run(
      project.projectKey,
      formatDecisionId(project.prefix, readNumber(row, 'number')),
      readText(row, 'uid')
    )
  }
}

export function refreshSourceRepoIds(
  scope: IssueWriteScope,
  projectKey: string,
  sourceRepoIds: string[]
): void {
  const current = readProject(scope.db, projectKey)
  if (!current || JSON.stringify(current.sourceRepoIds) === JSON.stringify(sourceRepoIds)) {
    return
  }
  scope.db
    .prepare('UPDATE projects SET source_repo_ids_json = ? WHERE project_key = ?')
    .run(JSON.stringify(sourceRepoIds), projectKey)
}

const REKEYED_TABLES = [
  'issues',
  'decisions',
  'labels',
  'saved_views',
  'aliases',
  'workflows',
  'workflow_runs',
  'workflow_events'
] as const

/** Moves every row under a dead project key to its live successor and keeps the old key resolvable. */
export function applyProjectKeyRemaps(scope: IssueWriteScope, remaps: ProjectKeyRemap[]): void {
  for (const remap of remaps) {
    for (const table of REKEYED_TABLES) {
      scope.db
        .prepare(`UPDATE ${table} SET project_key = ? WHERE project_key = ?`)
        .run(remap.to, remap.from)
    }
    scope.db
      .prepare('UPDATE projects SET project_key = ? WHERE project_key = ?')
      .run(remap.to, remap.from)
    scope.db
      .prepare('UPDATE project_key_aliases SET project_key = ? WHERE project_key = ?')
      .run(remap.to, remap.from)
    scope.db
      .prepare('INSERT OR REPLACE INTO project_key_aliases (old_key, project_key) VALUES (?, ?)')
      .run(remap.from, remap.to)
    scope.touch(remap.from)
    scope.touch(remap.to)
  }
}
