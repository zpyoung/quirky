import type Database from '../../sqlite/sync-database'
import {
  readProfileStatePartsAuthorities,
  type ProfileStatePartsAuthority
} from './profile-state-parts-authority'
import { readProfileStatePartsPayload } from './profile-state-parts-storage'
import {
  validateProfileStateDocumentPayload,
  validateProfileStateDocumentRow,
  type ProfileStateDocument
} from './profile-state-document-validation'
import { assertProfileStateDocumentRevision } from './profile-state-revision'

export function* readStoredProfileStateDocuments(
  db: Database.Database,
  profileRevision: number,
  retainParsedValue: boolean,
  domains?: readonly string[]
): Iterable<ProfileStateDocument & { value?: unknown }> {
  if (domains?.length === 0) {
    return
  }
  const split = readProfileStatePartsAuthorities(db, profileRevision, domains)
  const splitDomains = split ? [...split.keys()] : []
  const payload =
    splitDomains.length === 0
      ? 'payload'
      : `CASE WHEN domain IN (${splitDomains.map(() => '?').join(',')}) THEN NULL ELSE payload END AS payload`
  const where = domains ? `WHERE domain IN (${domains.map(() => '?').join(',')})` : ''
  for (const row of db
    .prepare(`SELECT domain, ${payload}, domain_version, revision, updated_at, content_hash
    FROM profile_state_documents ${where} ORDER BY rowid`)
    .iterate(...splitDomains, ...(domains ?? []))) {
    const authority = typeof row.domain === 'string' ? split?.get(row.domain) : undefined
    const document = authority
      ? readProfileStatePartsDocument(db, authority, retainParsedValue)
      : validateProfileStateDocumentRow(row, { retainParsedValue })
    assertProfileStateDocumentRevision(document.revision, profileRevision, document.domain)
    yield document
  }
}

export function readProfileStatePartsDocument(
  db: Database.Database,
  authority: ProfileStatePartsAuthority,
  retainParsedValue = false
): ProfileStateDocument & { value?: unknown } {
  const { legacyRevision: _legacyRevision, legacyHash: _legacyHash, ...header } = authority
  const payload = readProfileStatePartsPayload(db, authority)
  return validateProfileStateDocumentPayload(header, payload, { retainParsedValue })
}
