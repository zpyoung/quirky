import {
  ScopedSqliteDatabase,
  type ScopedDatabaseDirectorySource
} from '../fork-heimdall/scoped-sqlite-database'
import type Database from '../sqlite/sync-database'
import { IssuesError } from '../../shared/issues/issues-error'
import { ISSUES_DATABASE_MIGRATIONS, ISSUES_DATABASE_SCHEMA_VERSION } from './issue-store-schema'

export const ISSUES_DATABASE_BUSY_TIMEOUT_MS = 5_000
const REVISION_META_KEY = 'revision'

/** Handle given to a write transaction; `touch` marks the project keys whose rows changed. */
export type IssueWriteScope = {
  db: Database.Database
  now: number
  touch(projectKey: string): void
}

/** Runs one write transaction and returns its result; the service adds change notification. */
export type IssueWriter = <T>(work: (scope: IssueWriteScope) => T) => T

export type IssueWriteOutcome<T> = { value: T; revision: number; projectKeys: string[] }

/** Lazily owns the profile-scoped issues database; opens read-only when its schema is newer. */
export class IssueStore {
  private readonly scoped: ScopedSqliteDatabase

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
   * Runs `work` in one BEGIN IMMEDIATE transaction. The store revision advances once, and only
   * when `work` touched at least one project key, so no-op calls stay invisible to listeners.
   */
  write<T>(now: number, work: (scope: IssueWriteScope) => T): IssueWriteOutcome<T> {
    if (this.isReadOnly()) {
      throw new IssuesError('unavailable', 'Issues database is read-only')
    }
    const db = this.connection()
    const touched = new Set<string>()
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = work({ db, now, touch: (projectKey) => touched.add(projectKey) })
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
