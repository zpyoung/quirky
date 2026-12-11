import { statfsSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../../../sqlite/sync-database'

const MIN_FREE_BYTES = 4 * 1024 * 1024
const RECLAIM_PAGES_PER_STEP = 64
const MAX_RECLAIM_STEPS = 256
const RECLAIM_WORK_MS = 100
const MAX_LEGACY_LIVE_BYTES = 32 * 1024 * 1024
const MAX_CONVERSION_ATTEMPTS = 3

/** Require the WAL reset race fix before adding a second writing connection. */
function supportsConcurrentCheckpoint(db: Database.Database): boolean {
  const version = db.prepare('SELECT sqlite_version() AS version').get()?.version
  if (typeof version !== 'string') {
    return false
  }
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  return major > 3 || (major === 3 && (minor > 51 || (minor === 51 && patch >= 3)))
}

export function reclaimOrchestrationDbPages(db: Database.Database): boolean {
  if (!supportsConcurrentCheckpoint(db) || db.pragma('auto_vacuum', { simple: true }) !== 2) {
    return false
  }
  const pageSize = Number(db.pragma('page_size', { simple: true }))
  let free = Number(db.pragma('freelist_count', { simple: true }))
  if (!(free * pageSize >= MIN_FREE_BYTES)) {
    return false
  }
  const deadline = performance.now() + RECLAIM_WORK_MS
  for (let i = 0; i < MAX_RECLAIM_STEPS && free > 0 && performance.now() < deadline; i++) {
    db.exec(`PRAGMA incremental_vacuum(${RECLAIM_PAGES_PER_STEP})`)
    const remaining = Number(db.pragma('freelist_count', { simple: true }))
    if (remaining >= free) {
      break
    }
    free = remaining
  }
  // With busy_timeout=0 an external reader pinning WAL causes a harmless skip.
  db.pragma('wal_checkpoint(TRUNCATE)')
  return true
}

export function convertLegacyOrchestrationDb(db: Database.Database, filename: string): boolean {
  if (!supportsConcurrentCheckpoint(db) || db.pragma('auto_vacuum', { simple: true }) !== 0) {
    return false
  }
  const pageSize = Number(db.pragma('page_size', { simple: true }))
  const pageCount = Number(db.pragma('page_count', { simple: true }))
  const freePages = Number(db.pragma('freelist_count', { simple: true }))
  const liveBytes = (pageCount - freePages) * pageSize
  if (
    !(liveBytes > 0 && liveBytes <= MAX_LEGACY_LIVE_BYTES && freePages * pageSize >= MIN_FREE_BYTES)
  ) {
    return false
  }
  const { bavail, bsize } = statfsSync(dirname(filename))
  if (bavail * bsize < 2 * pageCount * pageSize) {
    return false
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS orchestration_legacy_conversion (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      attempts INTEGER NOT NULL
    )`)
    const claim = db
      .prepare(`INSERT INTO orchestration_legacy_conversion (id, attempts) VALUES (1, 1)
      ON CONFLICT(id) DO UPDATE SET attempts = attempts + 1 WHERE attempts < ?`)
      .run(MAX_CONVERSION_ATTEMPTS)
    db.exec('COMMIT')
    if (claim.changes === 0) {
      return false
    }
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
  // SQLite rewrites the same file transactionally; no replacement can strand open connections.
  db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM')
  return db.pragma('auto_vacuum', { simple: true }) === 2
}
