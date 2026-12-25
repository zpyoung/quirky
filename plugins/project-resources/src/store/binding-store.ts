import { z } from 'zod'
import { ReferenceRefusal } from '../reference-refusal'
import {
  OWNING_HOST,
  resourceSourceSchema,
  type ResourceEntry,
  type ResourceSource
} from '../resource-entry'
import type { ResourceStore, Sighting } from './resource-store'
import type { StoreScope } from './resources-db'

/** `followed` is the only one that no person decided. The host proved it is the same item. */
export const bindingCauseSchema = z.enum(['relinked', 'accepted', 'followed'])
export type BindingCause = z.infer<typeof bindingCauseSchema>

const replacedSchema = z.object({
  revision: z.number(),
  source_json: z.string(),
  source_revision: z.string().nullable(),
  bound_at: z.number(),
  replaced_at: z.number(),
  cause: bindingCauseSchema
})
export type ReplacedBinding = {
  revision: number
  source: ResourceSource
  sourceRevision: string | null
  boundAt: number
  replacedAt: number
  /** Why the next binding took over. */
  cause: BindingCause
}

/** What each resource points to, and everything it pointed to before. */
export class BindingStore {
  private readonly scope: StoreScope
  private readonly resources: ResourceStore

  constructor(scope: StoreScope, resources: ResourceStore) {
    this.scope = scope
    this.resources = resources
  }

  sightingOf(id: string): string | null {
    const row = this.scope.db
      .prepare('SELECT sighting FROM resources WHERE host_id = ? AND project_key = ? AND id = ?')
      .get(OWNING_HOST, this.scope.projectKey, id)
    return row ? z.object({ sighting: z.string().nullable() }).parse(row).sighting : null
  }

  /** Points a resource somewhere else. Its ID, name, notes, collections and links stay. */
  rebind(
    { id, source: earlier, binding }: ResourceEntry,
    source: ResourceSource,
    { sighting, revision }: Sighting,
    cause: BindingCause
  ): void {
    const { db, projectKey, now } = this.scope
    if (![null, id].includes(this.resources.idOf(source))) {
      throw new ReferenceRefusal('already_saved')
    }
    const at = now()
    db.prepare(
      `INSERT INTO replaced_bindings(host_id, project_key, resource_id, revision, source_json,
         source_revision, bound_at, replaced_at, cause) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      OWNING_HOST,
      projectKey,
      id,
      binding.revision,
      JSON.stringify(earlier),
      binding.sourceRevision,
      binding.boundAt,
      at,
      cause
    )
    db.prepare(
      `UPDATE resources SET identity = ?, source_json = ?, source_revision = ?, sighting = ?,
         binding_revision = binding_revision + 1, bound_at = ?, revision = revision + 1,
         updated_at = ?
       WHERE host_id = ? AND project_key = ? AND id = ?`
    ).run(
      source.identity,
      JSON.stringify(source),
      revision,
      sighting,
      at,
      at,
      OWNING_HOST,
      projectKey,
      id
    )
    // What was found at the old place says nothing about the new one.
    db.prepare(
      'DELETE FROM resource_health WHERE host_id = ? AND project_key = ? AND resource_id = ?'
    ).run(OWNING_HOST, projectKey, id)
  }

  /** The same item as before, so only what the next check compares with is brought up to date. */
  confirm(id: string, { sighting, revision }: Sighting): void {
    this.scope.db
      .prepare(
        `UPDATE resources SET sighting = COALESCE(?, sighting),
           source_revision = COALESCE(source_revision, ?)
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(sighting, revision, OWNING_HOST, this.scope.projectKey, id)
  }

  /** Newest first. The current binding is part of the entry. */
  replaced(id: string): ReplacedBinding[] {
    return this.scope.db
      .prepare(
        `SELECT * FROM replaced_bindings WHERE host_id = ? AND project_key = ? AND resource_id = ?
         ORDER BY revision DESC`
      )
      .all(OWNING_HOST, this.scope.projectKey, id)
      .map((row) => {
        const value = replacedSchema.parse(row)
        return {
          revision: value.revision,
          source: resourceSourceSchema.parse(JSON.parse(value.source_json)),
          sourceRevision: value.source_revision,
          boundAt: value.bound_at,
          replacedAt: value.replaced_at,
          cause: value.cause
        }
      })
  }
}
