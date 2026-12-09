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
import { startJournalRowFold } from './journal-open'
import { deleteJournalEpochRows, iterateJournalEpochRows } from './journal-row-table'
import { journalItemProvenance } from './journal-item-provenance'
import { renderJournalState } from './journal-reducer'
import type { JournalReplacementItem } from './journal-epoch-replacement'

export type JournalRewindUndoArchive = {
  operationId: string
  archiveEpoch: string
  recordJson: string
}
export function createRewindUndoTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS journal_rewind_undo (
    session_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    archive_epoch TEXT NOT NULL,
    record_json TEXT NOT NULL,
    rewind_epoch TEXT,
    rewind_sequence INTEGER,
    PRIMARY KEY (session_id, operation_id)
  )`)
}

function removeArchives(
  db: Database.Database,
  sessionId: string,
  policy: 'all' | 'staged' | 'other',
  operationId: string
): void {
  const condition =
    policy === 'all'
      ? ''
      : policy === 'staged'
        ? ' AND rewind_epoch IS NULL'
        : ' AND operation_id <> ?'
  const key = policy === 'other' ? [sessionId, operationId] : [sessionId]
  const where = `WHERE session_id = ?${condition}`
  for (const row of db
    .prepare(`SELECT archive_epoch FROM journal_rewind_undo ${where}`)
    .all(...key)) {
    if (typeof row.archive_epoch === 'string') {
      deleteJournalEpochRows(db, sessionId, row.archive_epoch)
    }
  }
  db.prepare(`DELETE FROM journal_rewind_undo ${where}`).run(...key)
}

/** Prepare the inverse before touching a provider or workspace. A refused rewind leaves the last
 *  committed undo in place. The archive epoch is never a live cursor. */
export function stageJournalRewindUndo(
  db: Database.Database,
  record: AgentSessionRecord,
  source: AgentJournalCursor,
  operationId: string
): void {
  const sessionId = record.sessionId
  removeArchives(db, sessionId, 'staged', operationId)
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
  db.prepare(`INSERT INTO journal_rewind_undo (session_id, operation_id, archive_epoch, record_json)
    VALUES (?, ?, ?, ?)`).run(
    sessionId,
    operationId,
    archiveEpoch,
    JSON.stringify(encodeAgentSessionRecord(record))
  )
}

export function confirmJournalRewindUndo(
  db: Database.Database,
  sessionId: string,
  operationId: string,
  rewind: AgentJournalCursor
): void {
  const changed = db
    .prepare(`UPDATE journal_rewind_undo SET rewind_epoch = ?, rewind_sequence = ?
    WHERE session_id = ? AND operation_id = ?`)
    .run(rewind.epoch, rewind.sequence, sessionId, operationId)
  if (changed.changes > 0) {
    removeArchives(db, sessionId, 'other', operationId)
  }
}

export function forgetJournalRewindUndo(db: Database.Database, sessionId: string): void {
  removeArchives(db, sessionId, 'all', '')
}

export function readJournalRewindUndo(
  db: Database.Database,
  sessionId: string,
  current: AgentJournalCursor
): JournalRewindUndoArchive | null {
  const row = db
    .prepare(`SELECT operation_id, archive_epoch, record_json FROM journal_rewind_undo
    WHERE session_id = ? AND rewind_epoch = ? AND rewind_sequence = ?`)
    .get(sessionId, current.epoch, current.sequence)
  return typeof row?.operation_id === 'string' &&
    typeof row.archive_epoch === 'string' &&
    typeof row.record_json === 'string'
    ? {
        operationId: row.operation_id,
        archiveEpoch: row.archive_epoch,
        recordJson: row.record_json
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
