import type Database from '../../sqlite/sync-database'
import { ProfileStateRevisionConflictError } from './profile-state-document-validation'
import {
  PROFILE_STATE_PARTS_META_TABLE,
  readProfileStatePartsAuthorities
} from './profile-state-parts-authority'
import { withProfileStateReadSnapshot } from './profile-state-read-snapshot'
import { readProfileStateRevision } from './profile-state-revision'
import { readProfileStatePartsDocument } from './profile-state-stored-documents'
import { withProfileStateWriteTransaction } from './profile-state-write-transaction'

/** Refresh only authoritative, stale copies. Logical state and the profile revision do not move. */
export function refreshProfileStateLegacyDocuments(
  db: Database.Database,
  expectedRevision?: number
): void {
  function staleCopies() {
    const revision = readProfileStateRevision(db)
    const parts = readProfileStatePartsAuthorities(db, revision)
    const stale =
      parts && [...parts.values()].filter((part) => part.legacyRevision !== part.revision)
    if (stale?.length && expectedRevision !== undefined && revision !== expectedRevision) {
      throw new ProfileStateRevisionConflictError(expectedRevision, revision)
    }
    return stale
  }
  if (!withProfileStateReadSnapshot(db, staleCopies)?.length) {
    return
  }
  withProfileStateWriteTransaction(db, () => {
    for (const authority of staleCopies() ?? []) {
      const { domain, payload, domainVersion, revision, updatedAt, contentHash } =
        readProfileStatePartsDocument(db, authority)
      db.prepare(`UPDATE profile_state_documents SET payload = ?, domain_version = ?, revision = ?,
        updated_at = ?, content_hash = ? WHERE domain = ?`).run(
        payload,
        domainVersion,
        revision,
        updatedAt,
        contentHash,
        domain
      )
      db.prepare(`UPDATE ${PROFILE_STATE_PARTS_META_TABLE} SET legacy_revision = ?, legacy_hash = ?
        WHERE domain = ?`).run(revision, contentHash, domain)
    }
  })
}
