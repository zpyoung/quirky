import { randomUUID } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import { agentJournalLinkageFields } from '../../../shared/agent-session-journal-producer'
import {
  isPersistedAgentSessionRecord,
  type AgentSessionRecord
} from '../../../shared/agent-session-record'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../../shared/agent-session-record-stored-form'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session-queued-submission'
import type { AgentJournalCursor } from '../../../shared/agent-session-journal-types'
import { rewindUndoItemId } from '../checkpoints/rewind-checkpoint-schema'
import type { JournalHostDatabase } from './journal-host-database'
import { startJournalRowFold } from './journal-open'
import { deleteJournalEpochRows, iterateJournalEpochRows } from './journal-row-table'
import { journalItemProvenance } from './journal-item-provenance'
import { renderJournalState } from './journal-reducer'
import type { JournalReplacementItem } from './journal-epoch-replacement'

export type JournalRewindUndoArchive = {
  operationId: string
  archiveEpoch: string
  recordJson: string
  filesRestored: boolean | null
  targetItemId?: string
}
export function createRewindUndoTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS journal_rewind_undo (
    session_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    archive_epoch TEXT NOT NULL,
    record_json TEXT NOT NULL,
    rewind_epoch TEXT,
    rewind_sequence INTEGER,
    files_restored INTEGER,
    checkpoint_item_ids_json TEXT NOT NULL DEFAULT '[]',
    target_item_id TEXT,
    PRIMARY KEY (session_id, operation_id)
  )`)
  const columns = db.prepare('PRAGMA table_info(journal_rewind_undo)').all()
  if (!columns.some(({ name }) => name === 'files_restored')) {
    db.exec('ALTER TABLE journal_rewind_undo ADD COLUMN files_restored INTEGER')
  }
  if (!columns.some(({ name }) => name === 'checkpoint_item_ids_json')) {
    db.exec(
      `ALTER TABLE journal_rewind_undo ADD COLUMN checkpoint_item_ids_json TEXT NOT NULL DEFAULT '[]'`
    )
  }
  if (!columns.some(({ name }) => name === 'target_item_id')) {
    db.exec('ALTER TABLE journal_rewind_undo ADD COLUMN target_item_id TEXT')
  }
}

const EXPIRED_REWIND = `rewind_epoch IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM journal_sessions AS live
  WHERE live.session_id = journal_rewind_undo.session_id
    AND live.epoch = journal_rewind_undo.rewind_epoch
    AND journal_rewind_undo.rewind_sequence = (
      SELECT MAX(seq) FROM journal_rows WHERE session_id = live.session_id AND epoch = live.epoch
    )
)`

/** Keep expired snapshots on disk only until the checkpoint cleaner retires their refs. */
export function expireJournalRewindUndo(database: JournalHostDatabase, sessionId: string): boolean {
  if (
    database.readOnly ||
    !database.db
      .prepare(`SELECT 1 FROM journal_rewind_undo WHERE session_id = ? AND ${EXPIRED_REWIND}`)
      .get(sessionId)
  ) {
    return false
  }
  database.transaction((db) => removeArchives(db, sessionId, 'expired'))
  return true
}

function removeArchives(
  db: Database.Database,
  sessionId: string,
  policy: 'consumed' | 'staged' | 'other' | 'expired',
  operationId?: string
): void {
  const condition =
    policy === 'consumed'
      ? ''
      : policy === 'staged'
        ? ` AND rewind_epoch IS NULL${operationId === undefined ? '' : ' AND operation_id = ?'}`
        : policy === 'expired'
          ? ` AND ${EXPIRED_REWIND}`
          : ' AND operation_id <> ?'
  const key = operationId === undefined ? [sessionId] : [sessionId, operationId]
  const where = `WHERE session_id = ?${condition}`
  const rows = db
    .prepare(`SELECT archive_epoch, operation_id, rewind_epoch, checkpoint_item_ids_json
    FROM journal_rewind_undo ${where}`)
    .all(...key)
  if (rows.length === 0) {
    return
  }
  const retire = db.prepare(`UPDATE journal_rewind_checkpoints SET status = 'deleting'
    WHERE session_id = ? AND (item_id = ? OR item_id IN (SELECT value FROM json_each(?)))`)
  for (const row of rows) {
    if (typeof row.archive_epoch !== 'string' || typeof row.operation_id !== 'string') {
      continue
    }
    // A consumed archive brought those turns back; a staged rewind never removed them.
    const ids =
      policy !== 'consumed' && typeof row.rewind_epoch === 'string'
        ? String(row.checkpoint_item_ids_json)
        : '[]'
    retire.run(sessionId, rewindUndoItemId(row.operation_id), ids)
    deleteJournalEpochRows(db, sessionId, row.archive_epoch)
  }
  db.prepare(`DELETE FROM journal_rewind_undo ${where}`).run(...key)
}

/** Prepare the inverse before touching a provider or workspace. A refused rewind leaves the last
 *  committed undo in place. The archive epoch is never a live cursor. */
export function stageJournalRewindUndo(
  db: Database.Database,
  record: AgentSessionRecord,
  source: AgentJournalCursor,
  operationId: string,
  checkpointItemIds: readonly string[],
  targetItemId?: string
): void {
  const sessionId = record.sessionId
  removeArchives(db, sessionId, 'staged')
  removeArchives(db, sessionId, 'expired')
  const archiveEpoch = randomUUID()
  db.prepare(`INSERT INTO journal_rows (session_id, epoch, seq, ts, row_json)
    SELECT session_id, ?, seq, ts, json_set(row_json, '$.epoch', ?)
    FROM journal_rows WHERE session_id = ? AND epoch = ? AND seq <= ?`).run(
    archiveEpoch,
    archiveEpoch,
    sessionId,
    source.epoch,
    source.sequence
  )
  db.prepare(`INSERT INTO journal_rewind_undo (
    session_id, operation_id, archive_epoch, record_json, checkpoint_item_ids_json, target_item_id
  ) VALUES (?, ?, ?, ?, ?, ?)`).run(
    sessionId,
    operationId,
    archiveEpoch,
    JSON.stringify(encodeAgentSessionRecord(record)),
    JSON.stringify(checkpointItemIds),
    targetItemId ?? null
  )
}

export function confirmJournalRewindUndo(
  db: Database.Database,
  sessionId: string,
  operationId: string,
  rewind: AgentJournalCursor,
  filesRestored: boolean
): void {
  const changed = db
    .prepare(`UPDATE journal_rewind_undo SET rewind_epoch = ?, rewind_sequence = ?, files_restored = ?
    WHERE session_id = ? AND operation_id = ?`)
    .run(rewind.epoch, rewind.sequence, filesRestored ? 1 : 0, sessionId, operationId)
  if (changed.changes > 0) {
    removeArchives(db, sessionId, 'other', operationId)
  }
}

export function discardStagedJournalRewindUndo(
  db: Database.Database,
  sessionId: string,
  operationId: string
): void {
  removeArchives(db, sessionId, 'staged', operationId)
}

export function forgetJournalRewindUndo(db: Database.Database, sessionId: string): void {
  removeArchives(db, sessionId, 'consumed')
}

export function readJournalRewindUndo(
  db: Database.Database,
  sessionId: string,
  current: AgentJournalCursor
): JournalRewindUndoArchive | null {
  const row = db
    .prepare(`SELECT operation_id, archive_epoch, record_json, files_restored, target_item_id FROM journal_rewind_undo
    WHERE session_id = ? AND rewind_epoch = ? AND rewind_sequence = ?`)
    .get(sessionId, current.epoch, current.sequence)
  return typeof row?.operation_id === 'string' &&
    typeof row.archive_epoch === 'string' &&
    typeof row.record_json === 'string'
    ? {
        operationId: row.operation_id,
        archiveEpoch: row.archive_epoch,
        recordJson: row.record_json,
        filesRestored: row.files_restored === null ? null : row.files_restored === 1,
        ...(typeof row.target_item_id === 'string' ? { targetItemId: row.target_item_id } : {})
      }
    : null
}

export function restoreJournalRewindUndo(
  db: Database.Database,
  sessionId: string,
  undo: JournalRewindUndoArchive
): { record: AgentSessionRecord; items: JournalReplacementItem[] } | null {
  const raw: unknown = JSON.parse(undo.recordJson)
  if (!isPersistedAgentSessionRecord(raw) || raw.sessionId !== sessionId) {
    return null
  }
  const { record } = decodePersistedAgentSessionRecord(raw)
  const fold = startJournalRowFold({ sessionId, epoch: undo.archiveEpoch })
  for (const row of iterateJournalEpochRows(db, sessionId, undo.archiveEpoch)) {
    if (!fold.add(row)) {
      break
    }
  }
  const { state, damage, newer } = fold.finish()
  if (damage || newer || state.lastSequence === 0) {
    return null
  }
  const ignored = new Set<string>()
  for (const submission of state.submissions.values()) {
    if (isQueuedAgentJournalSubmission(submission) || submission.dispatchState === 'rejected') {
      ignored.add(agentJournalSubmissionKey(submission.clientMessageId))
    }
  }
  const items: JournalReplacementItem[] = []
  for (const item of renderJournalState(state).items) {
    if (ignored.has(item.itemId)) {
      continue
    }
    const identity = parseAgentJournalItemKey(item.itemId)
    if (!identity) {
      return null
    }
    const { ownerFence, executionOwner } = journalItemProvenance(state, item.itemId)
    items.push({
      identity,
      body: item.body,
      observedAt: item.observedAt,
      ownerFence: ownerFence ?? 0,
      ...(executionOwner === undefined ? {} : { executionOwner }),
      ...(item.turnScope ? { turnScope: item.turnScope } : {}),
      ...agentJournalLinkageFields(item)
    })
  }
  return { record, items }
}
