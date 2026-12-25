import { withReentrantImmediateTransaction } from '../fork-heimdall/transaction-scope'
import type Database from '../sqlite/sync-database'
import { LoopStoreError, type LoopDatabase } from './loop-database'

export type LoopRecordsDatabase = Pick<LoopDatabase, 'connection' | 'isReadOnly'>

/**
 * Runs `operation` in one immediate transaction, or refuses when the database is read-only. A call
 * made inside another joins it, so several stores can write together or not at all.
 */
export function writeLoopRecords<T>(
  database: LoopRecordsDatabase,
  operation: (db: Database.Database) => T
): T {
  if (database.isReadOnly()) {
    throw new LoopStoreError(
      'loop_store_read_only',
      'Loop database is read-only; its schema is newer than this build'
    )
  }
  const db = database.connection()
  return withReentrantImmediateTransaction(db, () => operation(db))
}
