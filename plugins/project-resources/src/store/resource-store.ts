import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ReferenceRefusal } from '../reference-refusal'
import {
  ENTRY_VERSION,
  OWNING_HOST,
  resourceEntrySchema,
  savedRevisionOf,
  type ResourceEntry,
  type ResourceSource
} from '../resource-entry'
import { NEEDS_ATTENTION } from './health-store'
import type { Receipt } from './operation-receipts'
import { readPageCursor, writePageCursor, type PagePosition } from './resource-page-cursor'
import { UnsupportedStoreVersion, type StoreScope } from './resources-db'
import { checkRevision } from './revision-conflict'

const rowSchema = z.object({
  id: z.string(),
  version: z.number(),
  project_key: z.string(),
  source_json: z.string(),
  binding_revision: z.number(),
  source_revision: z.string().nullable(),
  bound_at: z.number(),
  user_json: z.string(),
  excerpt: z.string().nullable(),
  visibility: z.string(),
  guidance_json: z.string().nullable(),
  pinned_at: z.number().nullable(),
  provenance_json: z.string(),
  revision: z.number(),
  created_at: z.number(),
  updated_at: z.number()
})

export function readEntry(row: unknown): ResourceEntry {
  const value = rowSchema.parse(row)
  if (value.version !== ENTRY_VERSION) {
    throw new UnsupportedStoreVersion(value.version)
  }
  return resourceEntrySchema.parse({
    version: value.version,
    id: value.id,
    scope: { hostId: OWNING_HOST, projectKey: value.project_key },
    source: JSON.parse(value.source_json),
    binding: {
      revision: value.binding_revision,
      sourceRevision: value.source_revision,
      boundAt: value.bound_at
    },
    user: JSON.parse(value.user_json),
    excerpt: value.excerpt,
    visibility: value.visibility,
    guidance: value.guidance_json === null ? null : JSON.parse(value.guidance_json),
    pinnedAt: value.pinned_at,
    revision: value.revision,
    provenance: JSON.parse(value.provenance_json),
    createdAt: value.created_at,
    updatedAt: value.updated_at
  })
}

/** `sighting` is the host's own note of which item it saw. Nothing outside this store reads it. */
export type Sighting = { sighting: string | null; revision: string | null }

type NewResource = Pick<ResourceEntry, 'source' | 'provenance'> & {
  label: string | null
  /** What the owning host saw there while saving. */
  seen?: Sighting
} & Partial<Pick<ResourceEntry, 'guidance' | 'excerpt' | 'visibility'>>

const BEFORE_THE_FIRST: PagePosition = [2, 0, '']

/** Every statement names one host and project, so no result can reveal another scope. */
export class ResourceStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  /** Pinned resources first, then the newest. */
  list(input: { limit: number; cursor?: string; attention?: boolean }): {
    items: ResourceEntry[]
    nextCursor: string | null
  } {
    const position = input.cursor ? readPageCursor(input.cursor) : BEFORE_THE_FIRST
    const rows = this.scope.db
      .prepare(
        `SELECT * FROM resources
         WHERE host_id = ? AND project_key = ? ${input.attention ? `AND id IN (${NEEDS_ATTENTION})` : ''}
           AND (pinned_at IS NOT NULL, created_at, id) < (?, ?, ?)
         ORDER BY pinned_at IS NOT NULL DESC, created_at DESC, id DESC LIMIT ?`
      )
      .all(
        OWNING_HOST,
        this.scope.projectKey,
        ...(input.attention ? [OWNING_HOST, this.scope.projectKey] : []),
        ...position,
        input.limit + 1
      )
    const items = rows.slice(0, input.limit).map(readEntry)
    const last = items.at(-1)
    return {
      items,
      nextCursor:
        rows.length > input.limit && last
          ? writePageCursor([last.pinnedAt === null ? 0 : 1, last.createdAt, last.id])
          : null
    }
  }

  count(): number {
    const row = this.scope.db
      .prepare('SELECT COUNT(*) AS total FROM resources WHERE host_id = ? AND project_key = ?')
      .get(OWNING_HOST, this.scope.projectKey)
    return z.object({ total: z.number() }).parse(row).total
  }

  find(id: string): ResourceEntry | null {
    const row = this.scope.db
      .prepare('SELECT * FROM resources WHERE host_id = ? AND project_key = ? AND id = ?')
      .get(OWNING_HOST, this.scope.projectKey, id)
    return row ? readEntry(row) : null
  }

  require(id: string): ResourceEntry {
    const entry = this.find(id)
    if (!entry) {
      throw new ReferenceRefusal('not_found')
    }
    return entry
  }

  requireRevision(id: string, expectedRevision: number): ResourceEntry {
    return checkRevision(this.require(id), expectedRevision)
  }

  /** The resource that already points to this source. */
  idOf({ identity }: ResourceSource): string | null {
    const row = this.scope.db
      .prepare('SELECT id FROM resources WHERE host_id = ? AND project_key = ? AND identity = ?')
      .get(OWNING_HOST, this.scope.projectKey, identity)
    return row ? z.string().parse(row.id) : null
  }

  /** Saving a source that is already here returns it unchanged, including its label. */
  save(input: NewResource): Receipt {
    const { db, projectKey, now } = this.scope
    const { source } = input
    const existing = this.idOf(source)
    if (existing) {
      return { subjectId: existing, outcome: 'exists' }
    }
    const id = `res_${randomUUID()}`
    const at = now()
    db.prepare(
      `INSERT INTO resources(host_id, project_key, id, version, identity, source_json,
         user_json, provenance_json, guidance_json, excerpt, visibility, revision, created_at,
         updated_at, source_revision, bound_at, sighting)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
    ).run(
      OWNING_HOST,
      projectKey,
      id,
      ENTRY_VERSION,
      source.identity,
      JSON.stringify(source),
      JSON.stringify({ label: input.label }),
      JSON.stringify(input.provenance),
      input.guidance ? JSON.stringify(input.guidance) : null,
      input.excerpt ?? null,
      input.visibility ?? 'people',
      at,
      at,
      savedRevisionOf(source) ?? input.seen?.revision ?? null,
      at,
      input.seen?.sighting ?? null
    )
    return { subjectId: id, outcome: 'saved' }
  }

  edit(
    { id, expectedRevision }: { id: string; expectedRevision: number },
    change: Partial<Pick<ResourceEntry, 'user' | 'guidance' | 'pinnedAt' | 'visibility'>>
  ): void {
    const next = { ...this.requireRevision(id, expectedRevision), ...change }
    this.scope.db
      .prepare(
        `UPDATE resources SET user_json = ?, guidance_json = ?, pinned_at = ?, visibility = ?,
           revision = revision + 1, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(
        JSON.stringify(next.user),
        next.guidance && JSON.stringify(next.guidance),
        next.pinnedAt,
        next.visibility,
        this.scope.now(),
        OWNING_HOST,
        this.scope.projectKey,
        id
      )
  }

  /** The foreign key removes the resource from its collections. */
  remove(id: string): void {
    this.scope.db
      .prepare('DELETE FROM resources WHERE host_id = ? AND project_key = ? AND id = ?')
      .run(OWNING_HOST, this.scope.projectKey, id)
  }
}
