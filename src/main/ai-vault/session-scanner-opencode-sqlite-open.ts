import { basename } from 'node:path'
import type { AiVaultScanIssue } from '../../shared/ai-vault-types'
import SyncDatabase from '../sqlite/sync-database'
import { classifySqliteReadFailure } from '../sqlite/sqlite-read-failure'
import { errorMessage } from './session-scanner-values'

// Why (#15036): the read used to inherit sqlite3's 0 ms busy timeout, so a
// genuinely contended open failed in ~1 ms. WAL readers almost never block on a
// writer, so this is insurance rather than the fix -- it stays a single bounded
// open, with no retry loop on top of sqlite's own busy handler.
const OPENCODE_SQLITE_BUSY_TIMEOUT_MS = 1_500

/**
 * Open one OpenCode database for reading.
 *
 * Read-only, plus `query_only` as a belt-and-suspenders guard so a bug in a
 * SELECT list can never mutate the user's opencode.db.
 * @param dbPath - Absolute path to an opencode.db file.
 * @returns An open handle the caller must close.
 */
export function openOpenCodeDatabaseReadonly(dbPath: string): SyncDatabase {
  const db = new SyncDatabase(dbPath, {
    readonly: true,
    fileMustExist: true,
    timeout: OPENCODE_SQLITE_BUSY_TIMEOUT_MS
  })
  try {
    db.pragma('query_only = ON')
    return db
  } catch (error) {
    try {
      db.close()
    } catch {
      // Why: close must not hide the query_only setup failure.
    }
    throw error
  }
}

/**
 * Run one synchronous read against an OpenCode database.
 * @param args.dbPath - Absolute path to an opencode.db file.
 * @param args.read - Synchronous reader; its result must be fully materialized.
 * @returns The reader's value; rethrows whatever SQLite raised.
 */
export function readOpenCodeDatabase<T>(args: {
  dbPath: string
  read: (db: SyncDatabase) => T
}): T {
  const db = openOpenCodeDatabaseReadonly(args.dbPath)
  try {
    return args.read(db)
  } finally {
    db.close()
  }
}

/**
 * Describe a whole-database read failure as a scan issue.
 *
 * Kinded so the panel renders this copy instead of counting a failed *source*
 * as a skipped *transcript*; `scope` rather than a new member — see
 * `aiVaultScanIssueSchema` in session-list-result-validation.ts.
 * @param dbPath - Absolute path to the opencode.db that could not be read.
 * @param error - The thrown value from the read.
 * @returns A kinded scan issue with actionable copy.
 */
export function openCodeDatabaseScanIssue(
  dbPath: string,
  error: unknown,
  agent: 'opencode' | 'zcode' = 'opencode'
): AiVaultScanIssue {
  const name = basename(dbPath)
  const label = agent === 'zcode' ? 'ZCode' : 'OpenCode'
  // `fileMustExist` already proved the database file is there before SQLite ran.
  const kind = classifySqliteReadFailure({ error, databaseFileExists: true })
  const detail =
    kind === 'contended'
      ? `${label} is writing to ${name} right now, so its history was skipped. It is read again on the next refresh.`
      : kind === 'unreadable'
        ? `${label} history in ${name} could not be read: ${errorMessage(error)}`
        : unopenableWalDetail(name, label)
  return { agent, kind: 'scope', path: dbPath, message: detail }
}

function unopenableWalDetail(name: string, label: string): string {
  return `${label} history in ${name} could not be read. Its write-ahead log cannot be opened read-only on this filesystem. Exit ${label} cleanly to flush the log.`
}
