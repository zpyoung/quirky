import { createHash } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import {
  profileStateDocumentChunks,
  profileStatePartDepth,
  type ProfileStateDocumentPart
} from './profile-state-document-parts'
import {
  hashProfileStatePayload,
  type ProfileStateValidatedDocument
} from './profile-state-document-validation'
import { assignProfileStatePartOrdinals } from './profile-state-part-ordinals'
import {
  partsAuthorityError,
  PROFILE_STATE_PARTS_META_TABLE,
  PROFILE_STATE_PARTS_TABLE,
  type ProfileStatePartsAuthority
} from './profile-state-parts-authority'

export type ProfileStatePartIndex = Map<string, { ordinal: number; hash: string }>

export function readProfileStatePartsPayload(
  db: Database.Database,
  authority: ProfileStatePartsAuthority
): string {
  return Array.from(profileStateDocumentChunks(readParts(db, authority.domain))).join('')
}

/** Check the existing part set before comparing or mutating it, without rebuilding a whole row. */
export function readProfileStatePartIndex(
  db: Database.Database,
  authority: ProfileStatePartsAuthority,
  onPart?: (part: ProfileStateDocumentPart) => void
): ProfileStatePartIndex {
  const index: ProfileStatePartIndex = new Map()
  const hash = createHash('sha256')
  for (const chunk of profileStateDocumentChunks(readParts(db, authority.domain, index, onPart))) {
    hash.update(chunk)
  }
  if (hash.digest('hex') !== authority.contentHash) {
    throw partsAuthorityError(authority.domain, 'document hash mismatch')
  }
  return index
}

function* readParts(
  db: Database.Database,
  domain: string,
  index?: ProfileStatePartIndex,
  onPart?: (part: ProfileStateDocumentPart) => void
): Iterable<ProfileStateDocumentPart> {
  const depth = profileStatePartDepth(domain)
  let previousOrdinal = -Infinity
  let previousPath: readonly string[] = []
  const seen = new Set<string>()
  for (const row of db
    .prepare(`SELECT part_key, ordinal, payload, content_hash
    FROM ${PROFILE_STATE_PARTS_TABLE} WHERE domain = ? ORDER BY ordinal`)
    .iterate(domain)) {
    if (
      typeof row.part_key !== 'string' ||
      typeof row.ordinal !== 'number' ||
      !Number.isSafeInteger(row.ordinal) ||
      row.ordinal <= previousOrdinal ||
      typeof row.payload !== 'string' ||
      row.content_hash !== hashProfileStatePayload(row.payload)
    ) {
      throw partsAuthorityError(domain, 'row is invalid')
    }
    let path: unknown
    try {
      path = JSON.parse(row.part_key)
      // The index path hashes fragments instead of assembling and parsing the complete JSON.
      if (index) {
        JSON.parse(row.payload)
      }
    } catch {
      throw partsAuthorityError(domain, 'row contains invalid JSON')
    }
    if (
      !Array.isArray(path) ||
      path.length === 0 ||
      depth === undefined ||
      path.length > depth ||
      !path.every((segment): segment is string => typeof segment === 'string') ||
      JSON.stringify(path) !== row.part_key
    ) {
      throw partsAuthorityError(domain, 'key is invalid')
    }
    let common = 0
    while (
      common < previousPath.length - 1 &&
      common < path.length - 1 &&
      previousPath[common] === path[common]
    ) {
      common++
    }
    for (let length = common + 1; length <= path.length; length++) {
      const key = length === path.length ? row.part_key : JSON.stringify(path.slice(0, length))
      if (seen.has(key)) {
        throw partsAuthorityError(domain, 'paths overlap or are out of order')
      }
      seen.add(key)
    }
    previousOrdinal = row.ordinal
    previousPath = path
    index?.set(row.part_key, { ordinal: row.ordinal, hash: row.content_hash })
    const part = { key: row.part_key, path, payload: row.payload }
    onPart?.(part)
    yield part
  }
  if (previousOrdinal === -Infinity) {
    throw partsAuthorityError(domain, 'rows are missing')
  }
}

export function writeProfileStateParts(
  db: Database.Database,
  document: ProfileStateValidatedDocument,
  parts: readonly ProfileStateDocumentPart[],
  previous: ProfileStatePartIndex | undefined,
  copy: { revision: number; contentHash: string }
): void {
  const { domain, domainVersion, revision, updatedAt, contentHash } = document
  db.prepare(`INSERT INTO ${PROFILE_STATE_PARTS_META_TABLE}
    (domain, domain_version, revision, updated_at, content_hash, legacy_revision, legacy_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(domain) DO UPDATE SET domain_version = excluded.domain_version,
      revision = excluded.revision, updated_at = excluded.updated_at, content_hash = excluded.content_hash,
      legacy_revision = excluded.legacy_revision, legacy_hash = excluded.legacy_hash
  `).run(domain, domainVersion, revision, updatedAt, contentHash, copy.revision, copy.contentHash)
  const ordinals = assignProfileStatePartOrdinals(
    parts.map(({ key }) => previous?.get(key)?.ordinal)
  )
  const upsert = db.prepare(`INSERT INTO ${PROFILE_STATE_PARTS_TABLE}
    (domain, part_key, ordinal, payload, content_hash) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(domain, part_key) DO UPDATE SET ordinal = excluded.ordinal,
      payload = excluded.payload, content_hash = excluded.content_hash`)
  const reorder = db.prepare(`UPDATE ${PROFILE_STATE_PARTS_TABLE}
    SET ordinal = ? WHERE domain = ? AND part_key = ?`)
  parts.forEach(({ key, payload }, position) => {
    const ordinal = ordinals[position]
    const hash = hashProfileStatePayload(payload)
    const before = previous?.get(key)
    if (before?.hash !== hash) {
      upsert.run(domain, key, ordinal, payload, hash)
    } else if (before.ordinal !== ordinal) {
      reorder.run(ordinal, domain, key)
    }
    previous?.delete(key)
  })
  if (previous?.size) {
    const remove = db.prepare(
      `DELETE FROM ${PROFILE_STATE_PARTS_TABLE} WHERE domain = ? AND part_key = ?`
    )
    for (const key of previous.keys()) {
      remove.run(domain, key)
    }
  }
}

export function deleteProfileStateParts(db: Database.Database, domain: string): void {
  db.prepare(`DELETE FROM ${PROFILE_STATE_PARTS_TABLE} WHERE domain = ?`).run(domain)
  db.prepare(`DELETE FROM ${PROFILE_STATE_PARTS_META_TABLE} WHERE domain = ?`).run(domain)
}
