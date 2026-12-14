import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { IssuesError } from './issues-error'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  type IssueKind,
  type IssuePriority,
  type IssueStatus
} from './issue-types'
import type { IssueMatchFacts, WorkflowLineage } from './workflows/workflow-run-types'
import { transaction } from './profile.mjs'
export type SqliteRow = Record<string, SQLOutputValue>
import {
  parseActor,
  parseLocation,
  readNumber,
  readText,
  readTextOrNull
} from './issues-row-mapping'

export const ISSUES_DATABASE_BUSY_TIMEOUT_MS = 5_000
const REVISION_META_KEY = 'revision'

/** Who is making a write: a caller of the service, or the workflow engine acting on a run. */
export type IssueWriteOrigin =
  | { kind: 'direct'; lineage: WorkflowLineage | null }
  | { kind: 'workflow'; runId: string; stepId: string | null; lineage: WorkflowLineage }

/** Handle given to a write transaction; `touch` marks the project keys whose rows changed. */
export type IssueWriteScope = {
  db: DatabaseSync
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

function oneOf<T extends string>(values: readonly T[], value: string, column: string): T {
  const match = values.find((candidate) => candidate === value)
  if (match === undefined) {
    throw new Error(`Issues store column ${column} holds unknown value ${value}`)
  }
  return match
}

/** Reads the facts workflow triggers match on, or null when the issue does not exist. */
export function readIssueMatchFacts(db: DatabaseSync, uid: string): IssueMatchFacts | null {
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

function effectiveWorkflows(
  db: DatabaseSync,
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

export class IssueStore {
  private grants: () => ReadonlySet<string> = () => new Set()

  setProjectGrants(grants: () => ReadonlySet<string>) {
    this.grants = grants
  }

  constructor(
    private readonly db: DatabaseSync,
    private readonly checkFence: () => void,
    capacityProjects?: ReadonlySet<string>
  ) {
    // Count shared capacity without granting the scheduler access to other projects' runs.
    db.function('counts_toward_capacity', (key) =>
      typeof key === 'string' && (capacityProjects ?? this.grants()).has(key) ? 1 : 0
    )
    db.function('project_permitted', (key) =>
      typeof key === 'string' && this.grants().has(key) ? 1 : 0
    )
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF')
  }

  connection(): DatabaseSync {
    if (!this.db.isOpen) {
      throw new IssuesError('unavailable', 'Store is closed')
    }
    return this.db
  }

  close(): void {
    this.db.close()
  }

  revision(): number {
    const row = this.connection()
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(REVISION_META_KEY)
    return row ? Number(row.value) : 0
  }

  write<T>(
    now: number,
    work: (scope: IssueWriteScope) => T,
    origin: IssueWriteOrigin = { kind: 'direct', lineage: null }
  ): IssueWriteOutcome<T> {
    const db = this.connection()
    return transaction(db, () => {
      this.checkFence()
      const touched = new Set<string>()
      const noted = new Map<string, IssueMatchFacts | null>()
      const scope: IssueWriteScope = {
        db,
        now,
        origin,
        touch: (key) => touched.add(key),
        noteIssue(uid) {
          if (!noted.has(uid)) {
            noted.set(uid, readIssueMatchFacts(db, uid))
          }
        }
      }
      const value = work(scope)
      const changes: IssueChange[] = []
      for (const [uid, before] of noted) {
        const after = readIssueMatchFacts(db, uid)
        if (after && !(before && sameFacts(before, after))) {
          changes.push({ uid, before, after })
        }
      }
      if (changes.length) {
        logChanges(scope, changes)
      }
      if (touched.size) {
        db.prepare('UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = ?').run(
          REVISION_META_KEY
        )
      }
      this.checkFence()
      return { value, revision: this.revision(), projectKeys: [...touched] }
    })
  }

  readMeta(key: string): string | null {
    const row = this.connection().prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return row && typeof row.value === 'string' ? row.value : null
  }
}

export function writeMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}
