import {
  ScopedSqliteDatabase,
  type ScopedDatabaseDirectorySource
} from '../fork-heimdall/scoped-sqlite-database'
import type Database from '../sqlite/sync-database'
import { IssuesError } from '../../shared/issues/issues-error'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  type IssueKind,
  type IssuePriority,
  type IssueStatus
} from '../../shared/issues/issue-types'
import type {
  IssueMatchFacts,
  WorkflowLineage
} from '../../shared/issues/workflows/workflow-run-types'
import { ISSUES_DATABASE_MIGRATIONS, ISSUES_DATABASE_SCHEMA_VERSION } from './issue-store-schema'
import {
  parseActor,
  parseLocation,
  readNumber,
  readText,
  readTextOrNull
} from './issues-row-mapping'

export const ISSUES_DATABASE_BUSY_TIMEOUT_MS = 5_000
const REVISION_META_KEY = 'revision'
const DETECT_SAVEPOINT = 'workflow_detect'

/** Who is making a write: a caller of the service, or the workflow engine acting on a run. */
export type IssueWriteOrigin =
  | { kind: 'direct'; lineage: WorkflowLineage | null }
  | { kind: 'workflow'; runId: string; stepId: string | null; lineage: WorkflowLineage }

/** Handle given to a write transaction; `touch` marks the project keys whose rows changed. */
export type IssueWriteScope = {
  db: Database.Database
  now: number
  origin: IssueWriteOrigin
  touch(projectKey: string): void
  /** Call before the first write to an issue in this transaction; later calls for it are ignored. */
  noteIssue(uid: string): void
}

/** Runs one write transaction and returns its result; the service adds change notification. */
export type IssueWriter = <T>(work: (scope: IssueWriteScope) => T) => T

export type IssueWriteOutcome<T> = { value: T; revision: number; projectKeys: string[] }

/** One issue's match facts at the start and the end of a write; `before` is null for a new issue. */
export type IssueChange = { uid: string; before: IssueMatchFacts | null; after: IssueMatchFacts }

/** Runs inside the write transaction after the work and before commit; a throw is rolled back and logged. */
export type IssueAfterWriteHook = (scope: IssueWriteScope, changes: IssueChange[]) => void
export type IssueFactsReader = (db: Database.Database, uid: string) => IssueMatchFacts | null

function oneOf<T extends string>(values: readonly T[], value: string, column: string): T {
  const match = values.find((candidate) => candidate === value)
  if (match === undefined) {
    throw new Error(`Issues store column ${column} holds unknown value ${value}`)
  }
  return match
}

/** Reads the facts workflow triggers match on, or null when the issue does not exist. */
export function readIssueMatchFacts(db: Database.Database, uid: string): IssueMatchFacts | null {
  const row = db
    .prepare(
      `SELECT project_key, kind, priority, status, location_json, filed_by_json, worked_by_json,
         COALESCE(last_external_touch_at, last_touched_at) AS last_external_touch_at,
         COALESCE(status_changed_at, created_at) AS status_changed_at,
         automation_depth
       FROM issues WHERE uid = ?`
    )
    .get(uid)
  if (!row) {
    return null
  }
  const labels = db
    .prepare('SELECT name_lower FROM issue_labels WHERE issue_uid = ? ORDER BY rowid')
    .all(uid)
    .map((label) => readText(label, 'name_lower'))
  const workedBy = readTextOrNull(row, 'worked_by_json')
  const location = parseLocation(readTextOrNull(row, 'location_json'))
  return {
    uid,
    projectKey: readText(row, 'project_key'),
    kind: oneOf<IssueKind>(ISSUE_KINDS, readText(row, 'kind'), 'kind'),
    priority: oneOf<IssuePriority>(ISSUE_PRIORITIES, readText(row, 'priority'), 'priority'),
    status: oneOf<IssueStatus>(ISSUE_STATUSES, readText(row, 'status'), 'status'),
    labels,
    filedBy: parseActor(readText(row, 'filed_by_json')).kind === 'human' ? 'human' : 'agent',
    locationPath: location ? location.path : null,
    lastExternalTouchAt: readNumber(row, 'last_external_touch_at'),
    statusChangedAt: readNumber(row, 'status_changed_at'),
    automationDepth: readNumber(row, 'automation_depth'),
    workedByKind: workedBy === null ? null : parseActor(workedBy).kind
  }
}

function sameFacts(a: IssueMatchFacts, b: IssueMatchFacts): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function issuesWithUnreplayedChanges(db: Database.Database, uids: string[]): Set<string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT issue_uid FROM workflow_change_log
       WHERE issue_uid IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(uids))
  return new Set(rows.map((row) => readText(row, 'issue_uid')))
}

function effectiveWorkflows(
  db: Database.Database,
  projectKey: string
): { workflowUid: string; rev: number; position: number }[] {
  return db
    .prepare(
      `SELECT uid, live_rev, position FROM workflows
       WHERE project_key = ? AND enabled = 1 AND archived_at IS NULL AND live_rev IS NOT NULL
       ORDER BY position`
    )
    .all(projectKey)
    .map((row) => ({
      workflowUid: readText(row, 'uid'),
      rev: readNumber(row, 'live_rev'),
      position: readNumber(row, 'position')
    }))
}

function logChanges(scope: IssueWriteScope, changes: IssueChange[]): void {
  const insert = scope.db.prepare(
    `INSERT INTO workflow_change_log
       (issue_uid, project_key, before_json, after_json, origin_json, effective_json, at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  for (const change of changes) {
    insert.run(
      change.uid,
      change.after.projectKey,
      change.before ? JSON.stringify(change.before) : null,
      JSON.stringify(change.after),
      JSON.stringify(scope.origin),
      JSON.stringify(effectiveWorkflows(scope.db, change.after.projectKey)),
      scope.now
    )
  }
}

/** Lazily owns the profile-scoped issues database; opens read-only when its schema is newer. */
export class IssueStore {
  private readonly scoped: ScopedSqliteDatabase
  private afterWrite: IssueAfterWriteHook | null = null
  private readFacts: IssueFactsReader = readIssueMatchFacts

  constructor(options: { profileDirectory: ScopedDatabaseDirectorySource }) {
    this.scoped = new ScopedSqliteDatabase({
      profileDirectory: options.profileDirectory,
      supportsInMemory: true,
      subdirectory: 'issues',
      filename: 'issues.db',
      schemaVersion: ISSUES_DATABASE_SCHEMA_VERSION,
      migrations: ISSUES_DATABASE_MIGRATIONS,
      busyTimeoutMs: ISSUES_DATABASE_BUSY_TIMEOUT_MS,
      missingDirectoryMessage: 'Issues require a profile storage directory',
      readOnlyMessage: 'Issues database schema is newer than this build; database is read-only'
    })
  }

  connection(): Database.Database {
    return this.scoped.connection()
  }

  isReadOnly(): boolean {
    return this.scoped.isReadOnly()
  }

  close(): void {
    this.scoped.close()
  }

  revision(): number {
    const row = this.connection()
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(REVISION_META_KEY)
    return row ? Number(row.value) : 0
  }

  /**
   * Registers the hook that sees every noted issue change inside the write's transaction. With
   * none registered, writes behave as they did before workflows existed.
   */
  setAfterWrite(hook: IssueAfterWriteHook | null): void {
    this.afterWrite = hook
  }

  setFactsReader(read: IssueFactsReader): void {
    this.readFacts = read
  }

  /**
   * Runs `work` in one BEGIN IMMEDIATE transaction. The store revision advances once, and only
   * when `work` touched at least one project key, so no-op calls stay invisible to listeners.
   * After `work`, the after-write hook sees each noted issue's before and after facts. A hook
   * that throws is rolled back to its savepoint and its changes are logged for replay; the
   * issue write itself still commits.
   */
  write<T>(
    now: number,
    work: (scope: IssueWriteScope) => T,
    origin: IssueWriteOrigin = { kind: 'direct', lineage: null }
  ): IssueWriteOutcome<T> {
    if (this.isReadOnly()) {
      throw new IssuesError('unavailable', 'Issues database is read-only')
    }
    const db = this.connection()
    const touched = new Set<string>()
    const noted = new Map<string, IssueMatchFacts | null>()
    const hook = this.afterWrite
    const scope: IssueWriteScope = {
      db,
      now,
      origin,
      touch: (projectKey) => touched.add(projectKey),
      noteIssue: (uid) => {
        if (hook && !noted.has(uid)) {
          noted.set(uid, this.readFacts(db, uid))
        }
      }
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = work(scope)
      if (hook && noted.size > 0) {
        this.runAfterWrite(scope, hook, noted)
      }
      if (touched.size > 0) {
        db.prepare('UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = ?').run(
          REVISION_META_KEY
        )
      }
      const revision = this.revision()
      db.exec('COMMIT')
      return { value, revision, projectKeys: [...touched] }
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }

  private runAfterWrite(
    scope: IssueWriteScope,
    hook: IssueAfterWriteHook,
    noted: Map<string, IssueMatchFacts | null>
  ): void {
    const changes: IssueChange[] = []
    for (const [uid, before] of noted) {
      const after = this.readFacts(scope.db, uid)
      if (after && !(before && sameFacts(before, after))) {
        changes.push({ uid, before, after })
      }
    }
    if (changes.length === 0) {
      return
    }
    const behindLog = issuesWithUnreplayedChanges(
      scope.db,
      changes.map((change) => change.uid)
    )
    const inline = changes.filter((change) => !behindLog.has(change.uid))
    const logged = new Set(behindLog)
    if (inline.length > 0) {
      scope.db.exec(`SAVEPOINT ${DETECT_SAVEPOINT}`)
      try {
        hook(scope, inline)
        scope.db.exec(`RELEASE SAVEPOINT ${DETECT_SAVEPOINT}`)
      } catch (error) {
        if (!scope.db.isTransaction) {
          throw error
        }
        scope.db.exec(`ROLLBACK TO SAVEPOINT ${DETECT_SAVEPOINT}`)
        scope.db.exec(`RELEASE SAVEPOINT ${DETECT_SAVEPOINT}`)
        for (const change of inline) {
          logged.add(change.uid)
        }
      }
    }
    logChanges(
      scope,
      changes.filter((change) => logged.has(change.uid))
    )
  }

  readMeta(key: string): string | null {
    const row = this.connection().prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return row && typeof row.value === 'string' ? row.value : null
  }
}

export function writeMeta(db: Database.Database, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}
