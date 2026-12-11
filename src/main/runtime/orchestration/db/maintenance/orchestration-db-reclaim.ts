import type Database from '../../../../sqlite/sync-database'

const MIN_FREE_BYTES = 4 * 1024 * 1024
const RECLAIM_PAGES_PER_STEP = 64
const MAX_RECLAIM_STEPS = 256
const RECLAIM_WORK_MS = 100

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
