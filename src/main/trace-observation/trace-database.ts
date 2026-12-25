import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { withImmediateTransaction } from '../fork-heimdall/transaction-scope'
import { hardenSqliteDatabaseFiles } from '../sqlite/harden-database-files'
import Database from '../sqlite/sync-database'

/** Never rebuilds a file it can't read: that would report erased data that may still be there. */
export function openTraceDatabase(
  path: string,
  version: number,
  schema: string,
  /** Run on each open. It must leave a database that older builds of this version can use. */
  additions = ''
): Database {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new Database(path, { timeout: 5_000 })
  try {
    db.pragma('journal_mode = WAL')
    // Overwrites freed bytes, except copies left when rows move between pages. An erase rebuilds the file for those.
    db.pragma('secure_delete = ON')
    const found = db.pragma('user_version', { simple: true })
    if (found === 0) {
      withImmediateTransaction(db, () => db.exec(`${schema}; PRAGMA user_version = ${version};`))
    } else if (found !== version) {
      throw new Error('trace_database_version_unsupported')
    }
    if (additions) {
      withImmediateTransaction(db, () => db.exec(additions))
    }
    hardenSqliteDatabaseFiles(path)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** Writes the file again without the copies of deleted rows that `secure_delete` misses. */
export function rebuildWithoutDeletedBytes(db: Database): void {
  db.exec('VACUUM')
  discardDeletedBytes(db)
}

/** Empties the write-ahead log, which still has the bytes of rows deleted since the last checkpoint. */
export function discardDeletedBytes(db: Database): void {
  const [result] = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all()
  if (result?.busy !== 0) {
    throw new Error('trace_database_busy')
  }
}
