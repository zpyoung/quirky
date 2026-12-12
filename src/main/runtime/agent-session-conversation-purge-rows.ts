import type Database from '../sqlite/sync-database'
import { applyRewindCheckpointStorage } from '../native-chat/checkpoints/rewind-checkpoint-sqlite'

const JOURNAL_TABLES = [
  'journal_rows',
  'journal_sessions',
  'journal_repairs',
  'journal_imports',
  'journal_set_aside',
  'journal_rewind_undo'
] as const

/**
 * Deletes one chat's journal rows and turns its checkpoint rows into pending deletions in the same
 * transaction, so a crash after the purge commits still leaves the exact refs to remove.
 */
export function purgeConversationRows(db: Database.Database, sessionId: string): void {
  applyRewindCheckpointStorage(db, { kind: 'mark-deleting', sessionId, capturedAt: Date.now() })
  for (const table of JOURNAL_TABLES) {
    db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId)
  }
}
