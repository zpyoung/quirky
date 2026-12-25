import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { collectionSchema, type Collection } from '../collection'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST } from '../resource-entry'
import type { StoreScope } from './resources-db'
import { checkRevision } from './revision-conflict'

const MAX_COLLECTIONS = 100

const rowSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number(),
  revision: z.number(),
  created_at: z.number(),
  updated_at: z.number()
})

function readCollection(row: unknown): Collection {
  const { created_at: createdAt, updated_at: updatedAt, ...value } = rowSchema.parse(row)
  return collectionSchema.parse({ ...value, createdAt, updatedAt })
}

const SELECT_COLLECTIONS = `SELECT id, name, revision, created_at, updated_at,
    (SELECT COUNT(*) FROM memberships
     WHERE memberships.host_id = collections.host_id
       AND memberships.project_key = collections.project_key
       AND memberships.collection_id = collections.id) AS size
  FROM collections WHERE host_id = ? AND project_key = ?`

export class CollectionStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  list(): Collection[] {
    return this.scope.db
      .prepare(`${SELECT_COLLECTIONS} ORDER BY created_at, id`)
      .all(OWNING_HOST, this.scope.projectKey)
      .map(readCollection)
  }

  require(id: string): Collection {
    const row = this.scope.db
      .prepare(`${SELECT_COLLECTIONS} AND id = ?`)
      .get(OWNING_HOST, this.scope.projectKey, id)
    if (!row) {
      throw new ReferenceRefusal('not_found')
    }
    return readCollection(row)
  }

  requireRevision(id: string, expectedRevision: number): Collection {
    return checkRevision(this.require(id), expectedRevision)
  }

  create(name: string): string {
    if (this.list().length >= MAX_COLLECTIONS) {
      throw new ReferenceRefusal('limit_reached')
    }
    this.requireFreeName(name)
    const id = `col_${randomUUID()}`
    const at = this.scope.now()
    this.scope.db
      .prepare(
        `INSERT INTO collections(host_id, project_key, id, name, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`
      )
      .run(OWNING_HOST, this.scope.projectKey, id, name, at, at)
    return id
  }

  rename(id: string, expectedRevision: number, name: string): void {
    this.requireRevision(id, expectedRevision)
    this.requireFreeName(name, id)
    this.scope.db
      .prepare('UPDATE collections SET name = ? WHERE host_id = ? AND project_key = ? AND id = ?')
      .run(name, OWNING_HOST, this.scope.projectKey, id)
    this.touch(id)
  }

  /** Its memberships go with it. The resources stay in the catalog. */
  remove(id: string, expectedRevision: number): void {
    this.requireRevision(id, expectedRevision)
    this.scope.db
      .prepare('DELETE FROM collections WHERE host_id = ? AND project_key = ? AND id = ?')
      .run(OWNING_HOST, this.scope.projectKey, id)
  }

  /** Records a change to the members or their order. */
  touch(id: string): void {
    this.scope.db
      .prepare(
        `UPDATE collections SET revision = revision + 1, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(this.scope.now(), OWNING_HOST, this.scope.projectKey, id)
  }

  private requireFreeName(name: string, id = ''): void {
    const other = this.scope.db
      .prepare(
        'SELECT 1 FROM collections WHERE host_id = ? AND project_key = ? AND name = ? AND id <> ?'
      )
      .get(OWNING_HOST, this.scope.projectKey, name, id)
    if (other) {
      throw new ReferenceRefusal('name_in_use')
    }
  }
}
