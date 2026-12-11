import { withProfileStateWriteTransaction } from './profile-state-write-transaction'
import type Database from '../../sqlite/sync-database'
import { readCurrentAutomationRunsState } from './profile-state-automation-runs-storage'
import {
  PROFILE_STATE_DOCUMENT_VERSION,
  PROFILE_STATE_META_REVISION
} from './profile-state-database-schema'
import {
  ProfileStateRevisionConflictError,
  readProfileStateRevision
} from './profile-state-documents'
import {
  applyProfileStateAutomationRuns,
  clearProfileStateAutomationRuns,
  prepareProfileStateAutomationRunsDelta,
  prepareProfileStateAutomationRunsReplacement
} from './profile-state-automation-runs'
import { isRecord, validateProfileStateDocumentRow } from './profile-state-document-validation'
import { assertProfileStateDocumentRevision } from './profile-state-revision'
import {
  createProfileStatePartsTables,
  partsAuthorityError,
  readProfileStatePartsAuthorities
} from './profile-state-parts-authority'
import {
  deleteProfileStateParts,
  readProfileStatePartIndex,
  writeProfileStateParts,
  type ProfileStatePartIndex
} from './profile-state-parts-storage'
import {
  profileStatePartDepth,
  splitProfileStateDocument,
  type ProfileStateDocumentPart
} from './profile-state-document-parts'
import { readStoredProfileStateDocuments } from './profile-state-stored-documents'
import {
  applyProfileStateSessionDelta,
  type ProfileStateSessionDelta
} from './profile-state-session-delta'
import {
  prepareProfileStateDomainMutation,
  validateProfileStateDomainTransaction,
  type PreparedProfileStateMutation
} from './profile-state-domain-write-validation'

export { ProfileStateRevisionConflictError } from './profile-state-documents'

/** A storage-form replacement for one top-level profile-state domain. */
export type ProfileStateDomainReplacement = {
  /** Non-empty top-level domain name, for example `automationRuns`. */
  domain: string
  /** Canonical JSON payload, or null to remove the domain row. */
  payload: string | null
  /** Revision observed by the caller before it built this replacement. */
  expectedRevision: number
  domainVersion?: number
  now?: () => number
}

/** One row mutation inside a transaction that may update several domains. */
export type ProfileStateDomainMutation = Omit<ProfileStateDomainReplacement, 'expectedRevision'>

/**
 * A set of domain mutations guarded by one profile revision.
 *
 * A profile revision is shared by every row, so checking it once at the start
 * of the transaction gives callers an atomic cross-domain compare-and-swap.
 */
export type ProfileStateDomainTransaction = {
  expectedRevision: number
  replacements: readonly ProfileStateDomainMutation[]
  sessionDeltas?: readonly ProfileStateSessionDelta[]
  /** Changed run projection supplied by Store for selective row updates. */
  automationRunsAfter?: readonly unknown[]
  /** A complete replacement must also check split domains an older build removed. */
  complete?: boolean
}

export type ProfileStateDomainWriteResult = {
  changed: boolean
  revision: number
}

export type ProfileStateDomainTransactionResult = ProfileStateDomainWriteResult & {
  changedDomains: readonly string[]
}

/**
 * Replace one domain without serializing or rewriting the other domains.
 *
 * The caller supplies the revision it read with the domain. SQLite's
 * `BEGIN IMMEDIATE` plus the exact revision check fences stale Store instances
 * before the row and profile revision are changed. A null payload deletes the
 * row; the JSON literal `null` remains an explicit domain value.
 */
export function writeProfileStateDomain(
  db: Database.Database,
  replacement: ProfileStateDomainReplacement
): ProfileStateDomainWriteResult {
  const result = writeProfileStateDomains(db, {
    expectedRevision: replacement.expectedRevision,
    replacements: [
      {
        domain: replacement.domain,
        payload: replacement.payload,
        domainVersion: replacement.domainVersion,
        now: replacement.now
      }
    ]
  })
  return { changed: result.changed, revision: result.revision }
}

/**
 * Replace one or more domains in one SQLite transaction.
 *
 * Every changed row receives the same next profile revision. If any row
 * validation, payload write, or commit step fails, SQLite rolls back all row
 * changes and the profile revision remains unchanged.
 */
export function writeProfileStateDomains(
  db: Database.Database,
  transaction: ProfileStateDomainTransaction
): ProfileStateDomainTransactionResult {
  validateProfileStateDomainTransaction(transaction)

  const prepared = transaction.replacements.map(prepareProfileStateDomainMutation)

  return withProfileStateWriteTransaction(db, () => {
    const actualRevision = readProfileStateRevision(db)
    if (actualRevision !== transaction.expectedRevision) {
      throw new ProfileStateRevisionConflictError(transaction.expectedRevision, actualRevision)
    }
    const currentAutomationRuns = readCurrentAutomationRunsState(db, actualRevision)
    const authorities = readProfileStatePartsAuthorities(
      db,
      actualRevision,
      transaction.complete
        ? undefined
        : [
            ...prepared.map(({ domain }) => domain),
            ...(transaction.sessionDeltas ?? []).map(({ domain }) => domain)
          ]
    )
    let partsTables = authorities !== undefined
    const partIndexes = new Map<string, ProfileStatePartIndex>()

    const updates: PreparedProfileStateMutation[] = []
    for (const delta of transaction.sessionDeltas ?? []) {
      const { domain } = delta
      const authority = authorities?.get(domain)
      const previous = new Map<string, ProfileStateDocumentPart>()
      if (authority) {
        if (authority.contentHash !== delta.baseHash) {
          throw partsAuthorityError(domain, 'session delta baseline does not match')
        }
        const index = readProfileStatePartIndex(db, authority, (part) =>
          previous.set(part.key, part)
        )
        partIndexes.set(domain, index)
      } else {
        // An unchanged first write can acknowledge bytes still stored as a whole row.
        const [legacy] = readStoredProfileStateDocuments(db, actualRevision, true, [domain])
        const parts =
          legacy?.contentHash === delta.baseHash
            ? splitProfileStateDocument(domain, legacy.payload, legacy.value)
            : undefined
        if (!parts) {
          throw partsAuthorityError(domain, 'session delta baseline does not match')
        }
        for (const part of parts) {
          previous.set(part.key, part)
        }
      }
      if (delta.resultHash !== delta.baseHash) {
        const payload = applyProfileStateSessionDelta(delta, previous)
        const mutation = prepareProfileStateDomainMutation({ domain, payload })
        if (!mutation.parts) {
          throw partsAuthorityError(domain, 'session delta did not produce canonical parts')
        }
        updates.push(mutation)
      }
    }
    for (const mutation of prepared) {
      const authority = authorities?.get(mutation.domain)
      if (authority) {
        const index = readProfileStatePartIndex(db, authority)
        if (authority.contentHash !== mutation.payloadHash) {
          updates.push(mutation)
          if (mutation.parts) {
            partIndexes.set(mutation.domain, index)
          }
        }
        continue
      }
      const existing = db
        .prepare(
          `SELECT domain, payload, domain_version, revision, updated_at, content_hash
           FROM profile_state_documents WHERE domain = ?`
        )
        .get(mutation.domain)
      const existingRow =
        existing === undefined
          ? undefined
          : validateProfileStateDocumentRow(existing, {
              // An identical incoming payload has already passed JSON validation.
              validateJson: !(isRecord(existing) && existing.payload === mutation.payload)
            })
      if (existingRow) {
        assertProfileStateDocumentRevision(existingRow.revision, actualRevision, mutation.domain)
      }
      if (mutation.domain === 'automationRuns') {
        // Canonical history already has this hash; unchanged rows need no new projection.
        if (
          currentAutomationRuns.presence === 'array' &&
          mutation.payload?.startsWith('[') &&
          currentAutomationRuns.contentHash === mutation.payloadHash
        ) {
          continue
        }
        const normalized = prepareProfileStateAutomationRunsReplacement(
          db,
          mutation,
          actualRevision
        )
        if (normalized !== undefined) {
          if (normalized.changed) {
            updates.push({ ...mutation, automationRuns: normalized })
          }
          continue
        }
      }
      const unchanged =
        (mutation.payload === null && existingRow === undefined) ||
        (mutation.payload !== null && existingRow?.payload === mutation.payload)
      if (!unchanged) {
        updates.push(mutation)
      }
    }
    if (transaction.automationRunsAfter !== undefined) {
      const delta = prepareProfileStateAutomationRunsDelta(
        db,
        transaction.automationRunsAfter,
        PROFILE_STATE_DOCUMENT_VERSION,
        Date.now,
        actualRevision
      )
      if (delta === undefined) {
        throw new Error('Normalized automationRuns delta is unsupported')
      }
      if (delta.changed) {
        updates.push({
          domain: 'automationRuns',
          payload: null,
          domainVersion: PROFILE_STATE_DOCUMENT_VERSION,
          payloadHash: null,
          automationRuns: delta
        })
      }
    }

    if (updates.length === 0) {
      return { changed: false, revision: actualRevision, changedDomains: [] }
    }

    const nextRevision = actualRevision + 1
    for (const mutation of updates) {
      if (mutation.automationRuns) {
        applyProfileStateAutomationRuns(db, mutation.automationRuns, nextRevision)
        continue
      }
      if (mutation.domain === 'automationRuns') {
        clearProfileStateAutomationRuns(db)
      }
      const splitDomain = profileStatePartDepth(mutation.domain) !== undefined
      const authority = authorities?.get(mutation.domain)
      if (splitDomain && partsTables && (!authority || !mutation.parts)) {
        deleteProfileStateParts(db, mutation.domain)
      }
      if (mutation.payload === null) {
        db.prepare('DELETE FROM profile_state_documents WHERE domain = ?').run(mutation.domain)
      } else {
        const updatedAt = (mutation.now ?? Date.now)()
        if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) {
          throw new Error(`Profile state domain update timestamp is invalid: ${mutation.domain}`)
        }
        const { domain, domainVersion, payloadHash, parts } = mutation
        if (parts && payloadHash !== null) {
          if (!partsTables) {
            createProfileStatePartsTables(db)
            partsTables = true
          }
          writeProfileStateParts(
            db,
            { domain, domainVersion, revision: nextRevision, updatedAt, contentHash: payloadHash },
            parts,
            partIndexes.get(domain),
            { revision: nextRevision, contentHash: payloadHash }
          )
        }
        db.prepare(
          `INSERT INTO profile_state_documents
           (domain, payload, domain_version, revision, updated_at, content_hash)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(domain) DO UPDATE SET
             payload = excluded.payload,
             domain_version = excluded.domain_version,
             revision = excluded.revision,
             updated_at = excluded.updated_at,
             content_hash = excluded.content_hash`
        ).run(
          mutation.domain,
          mutation.payload,
          mutation.domainVersion,
          nextRevision,
          updatedAt,
          mutation.payloadHash
        )
      }
    }
    db.prepare(
      `INSERT INTO profile_state_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(PROFILE_STATE_META_REVISION, String(nextRevision))
    return {
      changed: true,
      revision: nextRevision,
      changedDomains: updates.map(({ domain }) => domain)
    }
  })
}
