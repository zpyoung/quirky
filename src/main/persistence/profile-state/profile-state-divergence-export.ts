import { join } from 'node:path'
import { ProfileStateRecoveryCommandError } from '../../../shared/profile-state-recovery-command'
import { durableWriteTempPath, writeFileDurableSync } from '../../durable-file-write'
import { openProfileStateDatabaseReadOnly } from './profile-state-database'
import { quarantineProfileStateDatabase } from './profile-state-database-quarantine'
import { validateProfileStateDocumentRow } from './profile-state-document-validation'
import { readDivergedProfileStateParts } from './profile-state-parts-authority'
import { withProfileStateReadSnapshot } from './profile-state-read-snapshot'
import { readProfileStateRevision } from './profile-state-revision'
import { readProfileStatePartsDocument } from './profile-state-stored-documents'

export function exportDivergedProfileState(databaseFile: string, profileId: string) {
  const quarantine = quarantineProfileStateDatabase(
    databaseFile,
    profileId,
    undefined,
    'profile-state-export-downgrade-divergence'
  )
  const opened = openProfileStateDatabaseReadOnly(
    join(quarantine.directory, 'profile-state.db'),
    profileId
  )
  try {
    const { db } = opened
    const report = withProfileStateReadSnapshot(db, () => {
      const revision = readProfileStateRevision(db)
      const readWholeRow = db.prepare(`SELECT domain, payload, domain_version, revision, updated_at,
        content_hash FROM profile_state_documents WHERE domain = ?`)
      const domains = readDivergedProfileStateParts(db, revision).map((authority) => {
        const row = readWholeRow.get(authority.domain)
        return {
          domain: authority.domain,
          lastSharedRevision: authority.legacyRevision,
          olderBuild: row === undefined ? null : validateProfileStateDocumentRow(row),
          committedParts: readProfileStatePartsDocument(db, authority)
        }
      })
      return { profileId, revision, domains }
    })
    if (report.domains.length === 0) {
      throw new ProfileStateRecoveryCommandError(
        'runtime_error',
        `No diverged downgrade rows were found. The copied database is at ${quarantine.directory}.`
      )
    }
    const path = join(quarantine.directory, 'profile-state-divergence.json')
    writeFileDurableSync(durableWriteTempPath(path), path, JSON.stringify(report, null, 2), 0o600)
    return {
      kind: 'divergence-export' as const,
      profileId,
      path,
      quarantineDirectory: quarantine.directory
    }
  } finally {
    opened.db.close()
  }
}
