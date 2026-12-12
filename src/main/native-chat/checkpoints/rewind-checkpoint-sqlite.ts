import type Database from '../../sqlite/sync-database'
import {
  isRewindUndoItemId,
  rewindUndoItemId,
  type RewindCheckpointEffect,
  type RewindCheckpointEffectValues,
  type RewindCheckpointRead,
  type RewindCheckpointReadValues,
  type RewindCheckpointRow,
  type RewindCheckpointStatus
} from './rewind-checkpoint-schema'

export type { RewindCheckpointRead }
export type RewindCheckpointReadResult = {
  kind: 'rewind-checkpoints'
  value: RewindCheckpointReadValues[RewindCheckpointRead['kind']]
}

const REWIND_CHECKPOINTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_rewind_checkpoints (
  session_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  checkpoint_ref TEXT NOT NULL,
  cwd TEXT NOT NULL,
  git_common_dir TEXT,
  status TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, item_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS journal_rewind_checkpoints_session_captured
  ON journal_rewind_checkpoints(session_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS journal_rewind_checkpoints_latest_ready
  ON journal_rewind_checkpoints(session_id, cwd, captured_at DESC)
  WHERE status = 'ready';
CREATE INDEX IF NOT EXISTS journal_rewind_checkpoints_deleting
  ON journal_rewind_checkpoints(captured_at ASC)
  WHERE status = 'deleting';
CREATE TABLE IF NOT EXISTS journal_checkpoint_retirements (
  session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  git_common_dir TEXT,
  retired_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, cwd)
) WITHOUT ROWID;`

/** Additive table without a user_version bump: older builds never read or write it. */
export function ensureRewindCheckpointsTable(db: Database.Database): void {
  db.exec(REWIND_CHECKPOINTS_SCHEMA)
  const columns = db.prepare('PRAGMA table_info(journal_rewind_checkpoints)').all()
  if (!columns.some((column) => column.name === 'git_common_dir')) {
    db.exec('ALTER TABLE journal_rewind_checkpoints ADD COLUMN git_common_dir TEXT')
  }
}

const SELECT_COLUMNS =
  'session_id, item_id, checkpoint_ref, cwd, git_common_dir, status, captured_at'

function decodeRow(raw: Record<string, unknown>): RewindCheckpointRow {
  const status = String(raw.status)
  const validStatus: RewindCheckpointStatus =
    status === 'capturing' ||
    status === 'ready' ||
    status === 'restored' ||
    status === 'used' ||
    status === 'missing' ||
    status === 'error' ||
    status === 'stale' ||
    status === 'deleting'
      ? status
      : 'error'
  return {
    sessionId: String(raw.session_id),
    itemId: String(raw.item_id),
    checkpointRef: String(raw.checkpoint_ref),
    cwd: String(raw.cwd),
    gitCommonDir:
      raw.git_common_dir === null || raw.git_common_dir === undefined
        ? null
        : String(raw.git_common_dir),
    status: validStatus,
    capturedAt: Number(raw.captured_at)
  }
}

function listSessionRows(db: Database.Database, sessionId: string): RewindCheckpointRow[] {
  return db
    .prepare(
      `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
       WHERE session_id=? ORDER BY captured_at DESC`
    )
    .all(sessionId)
    .map(decodeRow)
}

/** A session's checkpoint submission key -> the provider item id its message took, or null. */
export type RewindCheckpointProviderItemIds = (
  sessionId: string,
  submissionItemId: string
) => string | null

const NO_PROVIDER_ITEM_IDS: RewindCheckpointProviderItemIds = () => null

function lookupCheckpoint(
  db: Database.Database,
  sessionId: string,
  itemId: string,
  providerItemIdOf: RewindCheckpointProviderItemIds
): RewindCheckpointRow | null {
  const direct = db
    .prepare(
      `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=?`
    )
    .get(sessionId, itemId)
  if (direct) {
    return decodeRow(direct)
  }
  if (isRewindUndoItemId(itemId)) {
    return null
  }
  for (const row of listSessionRows(db, sessionId)) {
    if (providerItemIdOf(sessionId, row.itemId) === itemId) {
      return row
    }
  }
  return null
}

function selectForPrune(
  db: Database.Database,
  sessionId: string,
  itemIds: readonly string[],
  providerItemIdOf: RewindCheckpointProviderItemIds
): RewindCheckpointRow[] {
  const rows = listSessionRows(db, sessionId)
  if (rows.length === 0 || itemIds.length === 0) {
    return []
  }
  const wanted = new Set(itemIds)
  const matched: RewindCheckpointRow[] = []
  for (const row of rows) {
    if (wanted.has(row.itemId)) {
      matched.push(row)
      continue
    }
    const providerItemId = providerItemIdOf(sessionId, row.itemId)
    if (providerItemId && wanted.has(providerItemId)) {
      matched.push(row)
    }
  }
  return matched
}

function listExcessRows(
  db: Database.Database,
  sessionId: string,
  maxReady: number,
  maxTotal: number
): RewindCheckpointRow[] {
  const rows = listSessionRows(db, sessionId)
  const excess = new Map<string, RewindCheckpointRow>()
  let readySeen = 0
  rows
    .filter((row) => !isRewindUndoItemId(row.itemId))
    .forEach((row, index) => {
      if (row.status === 'ready') {
        readySeen += 1
        if (readySeen > maxReady) {
          excess.set(row.itemId, row)
        }
      }
      if (index >= maxTotal) {
        excess.set(row.itemId, row)
      }
    })
  return [...excess.values()]
}

export function readRewindCheckpointStorage(
  db: Database.Database,
  operation: RewindCheckpointRead,
  providerItemIdOf: RewindCheckpointProviderItemIds = NO_PROVIDER_ITEM_IDS
): RewindCheckpointReadValues[RewindCheckpointRead['kind']] {
  switch (operation.kind) {
    case 'lookup':
      return lookupCheckpoint(db, operation.sessionId, operation.itemId, providerItemIdOf)
    case 'latest-ready': {
      const row = db
        .prepare(
          `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
           WHERE session_id=? AND cwd=? AND status='ready'
           ORDER BY captured_at DESC LIMIT 1`
        )
        .get(operation.sessionId, operation.cwd)
      return row ? decodeRow(row) : null
    }
    case 'latest-rewind-undo': {
      const row = db
        .prepare(
          `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
           WHERE session_id=? AND item_id GLOB ? AND status IN ('ready', 'restored', 'used')
           ORDER BY captured_at DESC LIMIT 1`
        )
        .get(operation.sessionId, `${rewindUndoItemId('')}*`)
      return row ? decodeRow(row) : null
    }
    case 'list-session':
      return listSessionRows(db, operation.sessionId)
    case 'count-session': {
      const row = db
        .prepare(
          'SELECT COUNT(*) AS count FROM journal_rewind_checkpoints WHERE session_id=? AND item_id NOT GLOB ?'
        )
        .get(operation.sessionId, `${rewindUndoItemId('')}*`)
      return Number(row?.count ?? 0)
    }
    case 'list-deleting':
      return db
        .prepare(
          `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
           WHERE status='deleting' ORDER BY captured_at ASC LIMIT ?`
        )
        .all(operation.limit)
        .map(decodeRow)
    case 'list-retirements':
      return db
        .prepare(
          `SELECT session_id, cwd, git_common_dir FROM journal_checkpoint_retirements
           ORDER BY retired_at ASC LIMIT ?`
        )
        .all(operation.limit)
        .map((raw) => ({
          sessionId: String(raw.session_id),
          cwd: String(raw.cwd),
          gitCommonDir: typeof raw.git_common_dir === 'string' ? raw.git_common_dir : null
        }))
    case 'filter-deleting': {
      const checkStmt = db.prepare(
        `SELECT 1 FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=? AND status='deleting'`
      )
      return operation.itemIds.filter((itemId) =>
        Boolean(checkStmt.get(operation.sessionId, itemId))
      )
    }
    case 'select-for-prune':
      return selectForPrune(db, operation.sessionId, operation.itemIds, providerItemIdOf)
    case 'list-excess':
      return listExcessRows(db, operation.sessionId, operation.maxReady, operation.maxTotal)
  }
}

export function applyRewindCheckpointStorage(
  db: Database.Database,
  operation: RewindCheckpointEffect
): RewindCheckpointEffectValues[RewindCheckpointEffect['kind']] {
  switch (operation.kind) {
    case 'upsert': {
      const { row } = operation
      db.prepare(
        `INSERT INTO journal_rewind_checkpoints
           (session_id, item_id, checkpoint_ref, cwd, git_common_dir, status, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, item_id) DO UPDATE SET
           checkpoint_ref=excluded.checkpoint_ref,
           cwd=excluded.cwd,
           git_common_dir=excluded.git_common_dir,
           status=excluded.status,
           captured_at=excluded.captured_at`
      ).run(
        row.sessionId,
        row.itemId,
        row.checkpointRef,
        row.cwd,
        row.gitCommonDir,
        row.status,
        row.capturedAt
      )
      return undefined
    }
    case 'update-status':
      return (
        db
          .prepare(
            'UPDATE journal_rewind_checkpoints SET status=? WHERE session_id=? AND item_id=? AND status=?'
          )
          .run(operation.to, operation.sessionId, operation.itemId, operation.from).changes > 0
      )
    case 'mark-deleting': {
      const capturedAt = operation.capturedAt
      const statusGuard = operation.onlyDeleting ? ` AND status='deleting'` : ''
      const baseSql =
        capturedAt !== undefined
          ? `UPDATE journal_rewind_checkpoints SET status='deleting', captured_at=? WHERE session_id=?`
          : `UPDATE journal_rewind_checkpoints SET status='deleting' WHERE session_id=?`
      const runOne = (stmt: ReturnType<Database.Database['prepare']>, args: string[]) =>
        capturedAt !== undefined ? stmt.run(capturedAt, ...args) : stmt.run(...args)
      if (operation.itemIds && operation.itemIds.length > 0) {
        const stmt = db.prepare(`${baseSql} AND item_id=?${statusGuard}`)
        for (const itemId of operation.itemIds) {
          runOne(stmt, [operation.sessionId, itemId])
        }
      } else {
        runOne(db.prepare(`${baseSql}${statusGuard}`), [operation.sessionId])
      }
      return undefined
    }
    case 'delete-exact': {
      const removeStmt = db.prepare(
        operation.onlyDeleting
          ? `DELETE FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=? AND status='deleting'`
          : 'DELETE FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=?'
      )
      for (const itemId of operation.itemIds) {
        removeStmt.run(operation.sessionId, itemId)
      }
      return undefined
    }
    case 'record-retirement':
      db.prepare(
        `INSERT OR REPLACE INTO journal_checkpoint_retirements
           (session_id, cwd, git_common_dir, retired_at)
         SELECT session_id, cwd, MAX(git_common_dir), ?
         FROM journal_rewind_checkpoints WHERE session_id = ? GROUP BY session_id, cwd`
      ).run(operation.retiredAt, operation.sessionId)
      return undefined
    case 'delete-retirement':
      if (operation.cwd === undefined) {
        db.prepare('DELETE FROM journal_checkpoint_retirements WHERE session_id = ?').run(
          operation.sessionId
        )
      } else {
        db.prepare(
          'DELETE FROM journal_checkpoint_retirements WHERE session_id = ? AND cwd = ?'
        ).run(operation.sessionId, operation.cwd)
      }
      return undefined
    case 'delete-session': {
      const rows = listSessionRows(db, operation.sessionId)
      if (rows.length > 0) {
        db.prepare('DELETE FROM journal_rewind_checkpoints WHERE session_id=?').run(
          operation.sessionId
        )
      }
      return rows
    }
  }
}
