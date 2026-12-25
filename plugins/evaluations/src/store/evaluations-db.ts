import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { MIGRATIONS } from './evaluations-migrations'

const versionRow = z.object({ user_version: z.number() })

export class EvaluationsDb {
  readonly db: DatabaseSync
  private readonly checkFence: () => void
  private inTransaction = false

  constructor(directory: string | null, checkFence: () => void = () => {}) {
    this.checkFence = checkFence
    if (directory !== null) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(directory === null ? ':memory:' : join(directory, 'evaluations.db'))
    try {
      this.db.exec(
        'PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;'
      )
      this.migrate()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private version(): number {
    return versionRow.parse(this.db.prepare('PRAGMA user_version').get()).user_version
  }

  private migrate(): void {
    if (this.version() > MIGRATIONS.length) {
      throw new Error(`Unsupported evaluations database schema v${this.version()}`)
    }
    if (this.version() === MIGRATIONS.length) {
      return
    }
    this.transaction(() => {
      for (let version = this.version(); version < MIGRATIONS.length; version += 1) {
        this.db.exec(`${MIGRATIONS[version]}; PRAGMA user_version = ${version + 1};`)
      }
    })
  }

  /** One inside another joins it, so both are kept or neither is. */
  transaction<T>(work: () => T): T {
    if (this.inTransaction) {
      return work()
    }
    this.checkFence()
    this.db.exec('BEGIN IMMEDIATE')
    this.inTransaction = true
    try {
      const result = work()
      this.checkFence()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.inTransaction = false
    }
  }

  /** For text that must not be readable in the file afterwards. Not inside a transaction. */
  erase<T>(work: () => T): T {
    const result = this.transaction(work)
    // `secure_delete` misses the copies that are left when rows move between pages.
    this.db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)')
    return result
  }

  close(): void {
    this.db.close()
  }
}
