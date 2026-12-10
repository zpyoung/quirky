// The legacy queue table is only read by the journal v4 importer.

import type Database from '../../sqlite/sync-database'
import { createJournalQueueIndexes, migrateLegacyJournalQueue } from './journal-queue-storage'

/** Columns a later build added, so an older draft table can gain them in place. */
const NULLABLE_COLUMNS: readonly (readonly [name: string, type: string])[] = [
  ['hold_reason', 'TEXT'],
  ['returned_reason', 'TEXT'],
  ['returned_rejection', 'TEXT'],
  ['settled_at', 'INTEGER'],
  ['settled_by_op', 'TEXT'],
  ['consumed_as', 'TEXT'],
  ['carried_from', 'TEXT'],
  ['queued_epoch', 'TEXT'],
  ['queued_sequence', 'INTEGER'],
  ['options_json', 'TEXT']
]

export function migrateJournalQueue(db: Database.Database): void {
  createJournalQueueIndexes(db)
  const names = new Set(
    db
      .prepare('PRAGMA table_info(queued_messages)')
      .all()
      .flatMap((column) =>
        typeof column === 'object' &&
        column !== null &&
        'name' in column &&
        typeof column.name === 'string'
          ? [column.name]
          : []
      )
  )
  if (names.size === 0) {
    return
  }
  for (const [name, type] of NULLABLE_COLUMNS) {
    if (!names.has(name)) {
      db.exec(`ALTER TABLE queued_messages ADD COLUMN ${name} ${type}`)
    }
  }
  migrateLegacyJournalQueue(db)
}
