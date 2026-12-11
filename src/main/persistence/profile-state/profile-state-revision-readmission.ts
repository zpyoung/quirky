import { openProfileStateDatabaseReadOnly } from './profile-state-database'
import { readProfileStateRevision } from './profile-state-documents'
import { ProfileStateRevisionConflictError } from './profile-state-document-validation'
import Database from '../../sqlite/sync-database'

/** Reopening a live snapshot cannot adopt another writer's intervening revision. */
export function assertProfileStateRevisionOnDisk(
  databasePath: string,
  profileId: string,
  revision: number
): void {
  const admitted = openProfileStateDatabaseReadOnly(databasePath, profileId)
  try {
    const actual = readProfileStateRevision(admitted.db)
    if (actual !== revision) {
      throw new ProfileStateRevisionConflictError(revision, actual)
    }
  } finally {
    admitted.db.close()
  }
}

export function withProfileStateRevisionForCleanup(
  databasePath: string,
  revision: number,
  collect: () => void
): void {
  try {
    const db = new Database(databasePath, { fileMustExist: true, timeout: 0 })
    try {
      // Exclude a competing commit between the revision check and unlink. No data is written.
      db.exec('BEGIN IMMEDIATE')
      if (readProfileStateRevision(db) === revision) {
        collect()
      }
    } finally {
      db.close()
    }
  } catch {
    // An unavailable fence is not a failed save. Keep the candidates for another commit.
  }
}
