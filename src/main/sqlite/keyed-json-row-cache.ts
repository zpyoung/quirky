import { closeSync, mkdirSync, openSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import SyncDatabase from './sync-database'

type CacheStamp = { revision: string; receipt: string | null }
export type JsonCacheRow = { key: string; value: unknown }
export type JsonCacheLocation = { path: string; version: number; ordered?: boolean }
export type JsonCacheSnapshot = {
  revision: string | null
  receipt: string | null
  rows: JsonCacheRow[]
}
export type JsonCacheWrite = {
  location: JsonCacheLocation
  revision: string | null
  receipt: string | null
  rows: readonly JsonCacheRow[]
}
export type JsonCacheWriteResult = { revision: string } | { conflict: true }

const BUSY_TIMEOUT_MS = 25
const SQLITE_READONLY_ROLLBACK = 776

function readRevision(db: SyncDatabase): CacheStamp {
  const row = db.prepare('SELECT revision, receipt FROM cache_stamp WHERE id = 1').get()
  if (
    typeof row?.revision !== 'string' ||
    !(row.receipt === null || typeof row.receipt === 'string')
  ) {
    throw new Error('Invalid row cache stamp')
  }
  return { revision: row.revision, receipt: row.receipt }
}

function transaction<T>(db: SyncDatabase, begin: 'BEGIN' | 'BEGIN IMMEDIATE', run: () => T): T {
  db.exec(begin)
  try {
    const value = run()
    db.exec('COMMIT')
    return value
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}

function isUninitialized(db: SyncDatabase): boolean {
  return !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
}

function requireVersion(actual: unknown, expected: number): void {
  if (actual !== expected) {
    throw new Error(`Unsupported row cache version: ${String(actual)}`)
  }
}

/** A lock, damaged page or newer schema is not an empty cache. */
export function readKeyedJsonRows(location: JsonCacheLocation): JsonCacheSnapshot | null {
  try {
    statSync(location.path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
  try {
    return readCacheSnapshot(location, true)
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ERR_SQLITE_ERROR' ||
      !('errcode' in error) ||
      error.errcode !== SQLITE_READONLY_ROLLBACK
    ) {
      throw error
    }
    // SQLite needs a writable handle to roll back an interrupted cache transaction.
    return readCacheSnapshot(location, false)
  }
}

function readCacheSnapshot(
  location: JsonCacheLocation,
  readonly: boolean
): JsonCacheSnapshot | null {
  const db = new SyncDatabase(location.path, {
    readonly,
    fileMustExist: true,
    timeout: BUSY_TIMEOUT_MS
  })
  try {
    return transaction(db, 'BEGIN', () => {
      const version = db.pragma('user_version', { simple: true })
      if (version === 0 && isUninitialized(db)) {
        return null
      }
      requireVersion(version, location.version)
      const stamp = readRevision(db)
      const rows: JsonCacheRow[] = []
      const query = location.ordered
        ? 'SELECT key, payload FROM cache_rows ORDER BY ordinal, key'
        : 'SELECT key, payload FROM cache_rows'
      for (const { key, payload } of db.prepare(query).iterate()) {
        if (typeof key !== 'string' || typeof payload !== 'string') {
          throw new Error('Invalid row cache entry')
        }
        const value: unknown = JSON.parse(payload)
        rows.push({ key, value })
      }
      return { ...stamp, rows }
    })
  } finally {
    db.close()
  }
}

function createPrivateFile(path: string): void {
  try {
    statSync(path)
    return
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    closeSync(openSync(path, 'wx', 0o600))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  }
}

/** Write only changed rows, and never replace a store the caller did not read. */
export function writeKeyedJsonRows(write: JsonCacheWrite): JsonCacheWriteResult {
  const { location, revision, receipt, rows } = write
  if (revision === null) {
    createPrivateFile(location.path)
  }
  const db = new SyncDatabase(location.path, { fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
  try {
    return transaction(db, 'BEGIN IMMEDIATE', () => {
      const version = db.pragma('user_version', { simple: true })
      let current: CacheStamp | undefined
      if (version === 0 && isUninitialized(db)) {
        if (revision !== null) {
          return { conflict: true }
        }
        db.exec(`CREATE TABLE cache_stamp (
          id INTEGER PRIMARY KEY CHECK (id = 1), revision TEXT NOT NULL, receipt TEXT
        );
        CREATE TABLE cache_rows (
          key TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL
        ) WITHOUT ROWID;`)
        db.pragma(`user_version = ${location.version}`)
      } else {
        requireVersion(version, location.version)
        current = readRevision(db)
        if (current.revision !== revision) {
          return { conflict: true }
        }
      }

      const remaining = new Map<string, number>()
      let maxOrdinal = 0
      for (const { key, ordinal } of db.prepare('SELECT key, ordinal FROM cache_rows').iterate()) {
        if (typeof key !== 'string' || typeof ordinal !== 'number') {
          throw new Error('Invalid row cache key')
        }
        remaining.set(key, ordinal)
        maxOrdinal = Math.max(maxOrdinal, ordinal)
      }
      const upsert = db.prepare(`INSERT INTO cache_rows(key, ordinal, payload) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET ordinal = excluded.ordinal, payload = excluded.payload
        WHERE cache_rows.ordinal <> excluded.ordinal OR cache_rows.payload <> excluded.payload`)
      let previous = 0
      let changed = false
      for (const { key, value } of rows) {
        const payload = JSON.stringify(value)
        if (payload === undefined) {
          continue
        }
        const old = remaining.get(key)
        const ordinal = location.ordered
          ? old !== undefined && old > previous
            ? old
            : ++maxOrdinal
          : 0
        previous = ordinal
        remaining.delete(key)
        if (Number(upsert.run(key, ordinal, payload).changes) !== 0) {
          changed = true
        }
      }
      if (remaining.size > 0) {
        const remove = db.prepare('DELETE FROM cache_rows WHERE key = ?')
        for (const key of remaining.keys()) {
          remove.run(key)
        }
        changed = true
      }
      if (current && !changed && current.receipt === receipt) {
        return { revision: current.revision }
      }
      const next = randomUUID()
      db.prepare('INSERT OR REPLACE INTO cache_stamp(id, revision, receipt) VALUES (1, ?, ?)').run(
        next,
        receipt
      )
      return { revision: next }
    })
  } finally {
    db.close()
  }
}
