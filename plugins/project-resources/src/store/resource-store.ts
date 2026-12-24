import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { ReferenceRefusal } from '../reference-refusal'
import {
  ENTRY_VERSION,
  OWNING_HOST,
  resourceEntrySchema,
  type ResourceEntry,
  type ResourceSource
} from '../resource-entry'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import { inTransaction, UnsupportedStoreVersion } from './resources-db'

const RECEIPT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000

const rowSchema = z.object({
  id: z.string(),
  version: z.number(),
  project_key: z.string(),
  source_json: z.string(),
  user_json: z.string(),
  provenance_json: z.string(),
  revision: z.number(),
  created_at: z.number(),
  updated_at: z.number()
})
const receiptSchema = z.object({
  request_digest: z.string(),
  resource_id: z.string(),
  outcome: z.enum(['saved', 'exists', 'renamed', 'unlinked'])
})
type Outcome = z.infer<typeof receiptSchema>['outcome']

/** `digest` covers the whole request, so a retry is told apart from a reused ID. */
export type Operation = { operationId: string; digest: string }
export type SaveResult = { status: 'saved' | 'exists'; entry: ResourceEntry }
export type RenameResult = { status: 'renamed'; entry: ResourceEntry }
export type UnlinkResult = { status: 'unlinked'; id: string }

export class RevisionConflict extends Error {
  readonly current: ResourceEntry

  constructor(current: ResourceEntry) {
    super('This resource changed since it was read.')
    this.name = 'RevisionConflict'
    this.current = current
  }
}

function readEntry(row: unknown): ResourceEntry {
  const value = rowSchema.parse(row)
  if (value.version !== ENTRY_VERSION) {
    throw new UnsupportedStoreVersion(value.version)
  }
  return resourceEntrySchema.parse({
    version: value.version,
    id: value.id,
    scope: { hostId: OWNING_HOST, projectKey: value.project_key },
    source: JSON.parse(value.source_json),
    user: JSON.parse(value.user_json),
    revision: value.revision,
    provenance: JSON.parse(value.provenance_json),
    createdAt: value.created_at,
    updatedAt: value.updated_at
  })
}

/** Every statement names one host and project, so no result can reveal another scope. */
export class ResourceStore {
  private readonly db: DatabaseSync
  private readonly projectKey: string
  private readonly now: () => number

  constructor(db: DatabaseSync, projectKey: string, now: () => number = Date.now) {
    this.db = db
    this.projectKey = projectKey
    this.now = now
  }

  list(input: { limit: number; cursor?: string }): {
    items: ResourceEntry[]
    nextCursor: string | null
  } {
    const [createdAt, id] = input.cursor
      ? readPageCursor(input.cursor)
      : [Number.MAX_SAFE_INTEGER, '']
    const rows = this.db
      .prepare(
        `SELECT * FROM resources
         WHERE host_id = ? AND project_key = ? AND (created_at, id) < (?, ?)
         ORDER BY created_at DESC, id DESC LIMIT ?`
      )
      .all(OWNING_HOST, this.projectKey, createdAt, id, input.limit + 1)
    const items = rows.slice(0, input.limit).map(readEntry)
    const last = items.at(-1)
    return {
      items,
      nextCursor:
        rows.length > input.limit && last ? writePageCursor([last.createdAt, last.id]) : null
    }
  }

  /**
   * Saving a source that is already here returns it unchanged, including its label. The source is
   * resolved only for a new operation, so a retry still answers after its workspace is gone.
   */
  save(
    operation: Operation,
    input: { resolveSource: () => ResourceSource; label: string | null; savedFrom: 'desktop' }
  ): SaveResult {
    return inTransaction(this.db, () => {
      const receipt = this.receipt(operation)
      if (receipt) {
        const entry = this.byId(receipt.resource_id)
        if (!entry) {
          throw new ReferenceRefusal('already_removed')
        }
        return { status: receipt.outcome === 'exists' ? 'exists' : 'saved', entry }
      }
      const source = input.resolveSource()
      const existing = this.byIdentity(source.identity)
      if (existing) {
        this.record(operation, existing.id, 'exists')
        return { status: 'exists', entry: existing }
      }
      const id = `res_${randomUUID()}`
      const at = this.now()
      this.db
        .prepare(
          `INSERT INTO resources(host_id, project_key, id, version, identity, source_json,
             user_json, provenance_json, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(
          OWNING_HOST,
          this.projectKey,
          id,
          ENTRY_VERSION,
          source.identity,
          JSON.stringify(source),
          JSON.stringify({ label: input.label }),
          JSON.stringify({ savedFrom: input.savedFrom }),
          at,
          at
        )
      this.record(operation, id, 'saved')
      return { status: 'saved', entry: this.require(id) }
    })
  }

  rename(
    operation: Operation,
    input: { id: string; expectedRevision: number; label: string | null }
  ): RenameResult {
    return inTransaction(this.db, () => {
      if (this.receipt(operation)) {
        return { status: 'renamed', entry: this.require(input.id) }
      }
      const current = this.requireRevision(input.id, input.expectedRevision)
      this.db
        .prepare(
          `UPDATE resources SET user_json = ?, revision = revision + 1, updated_at = ?
           WHERE host_id = ? AND project_key = ? AND id = ?`
        )
        .run(
          JSON.stringify({ ...current.user, label: input.label }),
          this.now(),
          OWNING_HOST,
          this.projectKey,
          input.id
        )
      this.record(operation, input.id, 'renamed')
      return { status: 'renamed', entry: this.require(input.id) }
    })
  }

  unlink(operation: Operation, input: { id: string; expectedRevision: number }): UnlinkResult {
    return inTransaction(this.db, () => {
      if (!this.receipt(operation)) {
        this.requireRevision(input.id, input.expectedRevision)
        this.db
          .prepare('DELETE FROM resources WHERE host_id = ? AND project_key = ? AND id = ?')
          .run(OWNING_HOST, this.projectKey, input.id)
        this.record(operation, input.id, 'unlinked')
      }
      return { status: 'unlinked', id: input.id }
    })
  }

  private byId(id: string): ResourceEntry | null {
    const row = this.db
      .prepare('SELECT * FROM resources WHERE host_id = ? AND project_key = ? AND id = ?')
      .get(OWNING_HOST, this.projectKey, id)
    return row ? readEntry(row) : null
  }

  private byIdentity(identity: string): ResourceEntry | null {
    const row = this.db
      .prepare('SELECT * FROM resources WHERE host_id = ? AND project_key = ? AND identity = ?')
      .get(OWNING_HOST, this.projectKey, identity)
    return row ? readEntry(row) : null
  }

  private require(id: string): ResourceEntry {
    const entry = this.byId(id)
    if (!entry) {
      throw new ReferenceRefusal('not_found')
    }
    return entry
  }

  private requireRevision(id: string, expected: number): ResourceEntry {
    const entry = this.require(id)
    if (entry.revision !== expected) {
      throw new RevisionConflict(entry)
    }
    return entry
  }

  private receipt({ operationId, digest }: Operation) {
    const row = this.db
      .prepare(
        `SELECT request_digest, resource_id, outcome FROM receipts
         WHERE host_id = ? AND project_key = ? AND operation_id = ?`
      )
      .get(OWNING_HOST, this.projectKey, operationId)
    if (!row) {
      return null
    }
    const receipt = receiptSchema.parse(row)
    if (receipt.request_digest !== digest) {
      throw new ReferenceRefusal('operation_reused')
    }
    return receipt
  }

  /** Keeps IDs and a digest only, so a removed resource leaves nothing readable behind. */
  private record({ operationId, digest }: Operation, resourceId: string, outcome: Outcome): void {
    const at = this.now()
    this.db
      .prepare('DELETE FROM receipts WHERE host_id = ? AND project_key = ? AND created_at < ?')
      .run(OWNING_HOST, this.projectKey, at - RECEIPT_LIFETIME_MS)
    this.db
      .prepare(
        `INSERT INTO receipts(host_id, project_key, operation_id, request_digest, resource_id,
           outcome, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(OWNING_HOST, this.projectKey, operationId, digest, resourceId, outcome, at)
  }
}
