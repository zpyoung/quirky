import type Database from '../../sqlite/sync-database'
import { profileStatePartDepth } from './profile-state-document-parts'
import {
  ProfileStateDocumentCorruptionError,
  validateProfileStateDocumentHeader,
  type ProfileStateValidatedDocument
} from './profile-state-document-validation'
import { assertProfileStateDocumentRevision } from './profile-state-revision'

// Orca imports share the whole-row reader but use a different split format.
export const PROFILE_STATE_PARTS_TABLE = 'quirky_profile_state_document_parts'
export const PROFILE_STATE_PARTS_META_TABLE = 'quirky_profile_state_document_parts_meta'
const PARTS_SCHEMA_KEY = 'quirky_document_parts_schema'

export type ProfileStatePartsAuthority = ProfileStateValidatedDocument & {
  legacyRevision: number
  legacyHash: string
}

export function hasProfileStatePartsTables(db: Database.Database): boolean {
  const row = db
    .prepare(`SELECT
    (SELECT value FROM profile_state_meta WHERE key = ?) AS format,
    (SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name IN (?, ?)) AS tables
  `)
    .get(PARTS_SCHEMA_KEY, PROFILE_STATE_PARTS_TABLE, PROFILE_STATE_PARTS_META_TABLE)
  if (row?.format === '1' && row.tables === 2) {
    return true
  }
  if (row?.format === null && row.tables === 0) {
    return false
  }
  throw new ProfileStateDocumentCorruptionError('Profile state document parts schema is invalid')
}

/** Install the optional format in the first transaction that writes split state, without a bump. */
export function createProfileStatePartsTables(db: Database.Database): void {
  db.exec(`CREATE TABLE ${PROFILE_STATE_PARTS_META_TABLE} (
    domain TEXT PRIMARY KEY NOT NULL,
    domain_version INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    legacy_revision INTEGER NOT NULL,
    legacy_hash TEXT NOT NULL
  );
  CREATE TABLE ${PROFILE_STATE_PARTS_TABLE} (
    domain TEXT NOT NULL REFERENCES ${PROFILE_STATE_PARTS_META_TABLE}(domain) ON DELETE CASCADE,
    part_key TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    payload TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    PRIMARY KEY (domain, part_key)
  ) WITHOUT ROWID;`)
  db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)').run(PARTS_SCHEMA_KEY, '1')
}

/** Must run under the same SQLite snapshot as the data it admits. */
export function readProfileStatePartsAuthorities(
  db: Database.Database,
  profileRevision: number,
  domains?: readonly string[]
): Map<string, ProfileStatePartsAuthority> | undefined {
  return scanProfileStatePartsAuthorities(db, profileRevision, domains)
}

export function readDivergedProfileStateParts(
  db: Database.Database,
  profileRevision: number
): readonly ProfileStatePartsAuthority[] {
  const diverged: ProfileStatePartsAuthority[] = []
  scanProfileStatePartsAuthorities(db, profileRevision, undefined, (authority) => {
    diverged.push(authority)
  })
  return diverged
}

function scanProfileStatePartsAuthorities(
  db: Database.Database,
  profileRevision: number,
  domains?: readonly string[],
  onDivergence?: (authority: ProfileStatePartsAuthority) => void
): Map<string, ProfileStatePartsAuthority> | undefined {
  const splitDomains = domains?.filter((domain) => profileStatePartDepth(domain) !== undefined)
  if (splitDomains?.length === 0 || !hasProfileStatePartsTables(db)) {
    return undefined
  }
  const where = splitDomains ? `WHERE m.domain IN (${splitDomains.map(() => '?').join(',')})` : ''
  const result = new Map<string, ProfileStatePartsAuthority>()
  for (const row of db
    .prepare(`SELECT m.domain, m.domain_version, m.revision, m.updated_at,
      m.content_hash, m.legacy_revision, m.legacy_hash,
      d.revision AS copy_revision, d.content_hash AS copy_hash, d.domain_version AS copy_version,
      d.updated_at AS copy_updated_at
    FROM ${PROFILE_STATE_PARTS_META_TABLE} m LEFT JOIN profile_state_documents d ON d.domain = m.domain
    ${where}`)
    .iterate(...(splitDomains ?? []))) {
    const meta = validateProfileStateDocumentHeader(row)
    const legacyRevision = positiveInteger(row.legacy_revision)
    if (
      profileStatePartDepth(meta.domain) === undefined ||
      legacyRevision === undefined ||
      legacyRevision > meta.revision ||
      typeof row.legacy_hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.legacy_hash)
    ) {
      throw partsAuthorityError(meta.domain, 'metadata is invalid')
    }
    assertProfileStateDocumentRevision(meta.revision, profileRevision, meta.domain)
    const authority = { ...meta, legacyRevision, legacyHash: row.legacy_hash }
    const copy =
      row.copy_revision === null
        ? undefined
        : validateProfileStateDocumentHeader({
            domain: meta.domain,
            domain_version: row.copy_version,
            revision: row.copy_revision,
            updated_at: row.copy_updated_at,
            content_hash: row.copy_hash
          })
    if (copy) {
      assertProfileStateDocumentRevision(copy.revision, profileRevision, meta.domain)
    }
    if (copy?.revision === legacyRevision) {
      if (
        copy.contentHash !== row.legacy_hash ||
        (legacyRevision === meta.revision &&
          (copy.contentHash !== meta.contentHash ||
            copy.domainVersion !== meta.domainVersion ||
            copy.updatedAt !== meta.updatedAt))
      ) {
        throw partsAuthorityError(
          meta.domain,
          'downgrade copy does not match its recorded revision'
        )
      }
      result.set(meta.domain, authority)
      continue
    }
    // A downgraded writer can take over only if it started from the latest committed copy.
    // After an unclean downgrade, keep both versions instead of silently choosing a branch.
    if (legacyRevision !== meta.revision || (copy?.revision ?? profileRevision) <= meta.revision) {
      if (!onDivergence) {
        throw partsAuthorityError(meta.domain, 'downgrade copy diverged from committed parts')
      }
      onDivergence(authority)
    }
  }
  return result
}

export function partsAuthorityError(
  domain: string,
  detail: string
): ProfileStateDocumentCorruptionError {
  return new ProfileStateDocumentCorruptionError(
    `Profile state document parts ${detail}: ${domain}`,
    domain
  )
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
