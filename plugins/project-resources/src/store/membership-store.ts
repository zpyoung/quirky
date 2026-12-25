import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  membershipSchema,
  placementSchema,
  type Collection,
  type Membership,
  type Placement
} from '../collection'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST } from '../resource-entry'
import type { CollectionStore } from './collection-store'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import type { StoreScope } from './resources-db'
import { checkRevision } from './revision-conflict'

const MAX_COLLECTION_SIZE = 500

const rowSchema = z.object({
  id: z.string(),
  collection_id: z.string(),
  resource_id: z.string(),
  purpose: z.string(),
  label: z.string().nullable(),
  note: z.string().nullable(),
  position: z.number(),
  revision: z.number(),
  created_at: z.number(),
  updated_at: z.number()
})

function readMembership(row: unknown): Membership {
  const value = rowSchema.parse(row)
  return membershipSchema.parse({
    id: value.id,
    collectionId: value.collection_id,
    resourceId: value.resource_id,
    purpose: value.purpose,
    label: value.label,
    note: value.note,
    revision: value.revision,
    createdAt: value.created_at,
    updatedAt: value.updated_at
  })
}

export type MembershipText = Pick<Membership, 'purpose' | 'label' | 'note'>
const usedTextSchema = membershipSchema
  .pick({ purpose: true, label: true, note: true })
  .extend({ membershipId: z.string(), collectionName: z.string() })
export type NewMember = MembershipText & { resourceId: string }

export class MembershipStore {
  private readonly scope: StoreScope
  private readonly collections: CollectionStore

  constructor(scope: StoreScope, collections: CollectionStore) {
    this.scope = scope
    this.collections = collections
  }

  /** The cursor names the collection's revision, so a page can't skip or repeat after a move. */
  list(
    collection: Collection,
    input: { limit: number; cursor?: string }
  ): { items: Membership[]; nextCursor: string | null } {
    const [revision, position] = input.cursor
      ? readPageCursor(input.cursor)
      : [collection.revision, -1]
    if (revision !== collection.revision) {
      throw new ReferenceRefusal('invalid_cursor')
    }
    const rows = this.scope.db
      .prepare(
        `SELECT * FROM memberships
         WHERE host_id = ? AND project_key = ? AND collection_id = ? AND position > ?
         ORDER BY position LIMIT ?`
      )
      .all(OWNING_HOST, this.scope.projectKey, collection.id, position, input.limit + 1)
    const shown = rows.slice(0, input.limit)
    const last = rows.length > input.limit ? rowSchema.parse(shown.at(-1)) : null
    return {
      items: shown.map(readMembership),
      nextCursor: last && writePageCursor([collection.revision, last.position, last.id])
    }
  }

  require(id: string): Membership {
    const row = this.scope.db
      .prepare('SELECT * FROM memberships WHERE host_id = ? AND project_key = ? AND id = ?')
      .get(OWNING_HOST, this.scope.projectKey, id)
    if (!row) {
      throw new ReferenceRefusal('not_found')
    }
    return readMembership(row)
  }

  /** Those of the named resources that are in the collection now, in its order. */
  among(collectionId: string, resourceIds: string[]): Membership[] {
    return this.scope.db
      .prepare(
        `SELECT * FROM memberships
         WHERE host_id = ? AND project_key = ? AND collection_id = ?
           AND resource_id IN (SELECT value FROM json_each(?)) ORDER BY position`
      )
      .all(OWNING_HOST, this.scope.projectKey, collectionId, JSON.stringify(resourceIds))
      .map(readMembership)
  }

  /** Every collection in this scope that uses the named resources. */
  placements(resourceIds: string[]): Placement[] {
    return this.scope.db
      .prepare(
        `SELECT m.id AS membershipId, m.resource_id AS resourceId,
           m.collection_id AS collectionId, c.name AS collectionName
         FROM memberships m JOIN collections c
           ON c.host_id = m.host_id AND c.project_key = m.project_key AND c.id = m.collection_id
         WHERE m.host_id = ? AND m.project_key = ?
           AND m.resource_id IN (SELECT value FROM json_each(?))
         ORDER BY c.created_at, c.id`
      )
      .all(OWNING_HOST, this.scope.projectKey, JSON.stringify(resourceIds))
      .map((row) => placementSchema.parse({ ...row }))
  }

  /** One resource's uses, oldest collection first. A rename or a move never reorders them. */
  uses(
    resourceId: string,
    input: { limit: number; cursor?: string }
  ): { items: Placement[]; total: number; nextCursor: string | null } {
    const [createdAt, , after] = input.cursor ? readPageCursor(input.cursor) : [-1, 0, '']
    const uses = `FROM memberships m JOIN collections c
        ON c.host_id = m.host_id AND c.project_key = m.project_key AND c.id = m.collection_id
      WHERE m.host_id = ? AND m.project_key = ? AND m.resource_id = ?`
    const of = [OWNING_HOST, this.scope.projectKey, resourceId]
    const rows = this.scope.db
      .prepare(
        `SELECT m.id AS membershipId, m.resource_id AS resourceId, m.collection_id AS collectionId,
           c.name AS collectionName, c.created_at AS createdAt
         ${uses} AND (c.created_at, c.id) > (?, ?) ORDER BY c.created_at, c.id LIMIT ?`
      )
      .all(...of, createdAt, after, input.limit + 1)
      .map((row) => placementSchema.extend({ createdAt: z.number() }).parse({ ...row }))
    const shown = rows.slice(0, input.limit)
    const last = rows.length > input.limit ? shown.at(-1) : undefined
    return {
      items: shown.map(({ createdAt: _createdAt, ...placement }) => placement),
      total: z
        .object({ total: z.number() })
        .parse(this.scope.db.prepare(`SELECT COUNT(*) AS total ${uses}`).get(...of)).total,
      nextCursor: last ? writePageCursor([last.createdAt, 0, last.collectionId]) : null
    }
  }

  /** What every collection says about a resource. */
  textsOf(
    resourceId: string
  ): (MembershipText & { membershipId: string; collectionName: string })[] {
    return this.scope.db
      .prepare(
        `SELECT m.id AS membershipId, c.name AS collectionName, m.purpose, m.label, m.note
         FROM memberships m JOIN collections c
           ON c.host_id = m.host_id AND c.project_key = m.project_key AND c.id = m.collection_id
         WHERE m.host_id = ? AND m.project_key = ? AND m.resource_id = ?
         ORDER BY c.created_at, c.id`
      )
      .all(OWNING_HOST, this.scope.projectKey, resourceId)
      .map((row) => usedTextSchema.parse({ ...row }))
  }

  /** Adds every member at the end, or none of them. */
  add(collectionId: string, expectedRevision: number, members: NewMember[]): void {
    const collection = this.collections.requireRevision(collectionId, expectedRevision)
    const ids = members.map(({ resourceId }) => resourceId)
    if (new Set(ids).size !== ids.length || this.among(collectionId, ids).length > 0) {
      throw new ReferenceRefusal('already_in_collection')
    }
    if (collection.size + members.length > MAX_COLLECTION_SIZE) {
      throw new ReferenceRefusal('limit_reached')
    }
    const { db, projectKey, now } = this.scope
    const at = now()
    const insert = db.prepare(
      `INSERT INTO memberships(host_id, project_key, id, collection_id, resource_id, purpose,
         label, note, position, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?,
         (SELECT COALESCE(MAX(position), -1) + 1 FROM memberships
          WHERE host_id = ? AND project_key = ? AND collection_id = ?), 1, ?, ?)`
    )
    for (const { resourceId, purpose, label, note } of members) {
      const id = `mem_${randomUUID()}`
      const place = [OWNING_HOST, projectKey, collectionId]
      insert.run(
        OWNING_HOST,
        projectKey,
        id,
        collectionId,
        resourceId,
        purpose,
        label,
        note,
        ...place,
        at,
        at
      )
    }
    this.collections.touch(collectionId)
  }

  /** Leaves the collection's revision alone, so an edit and a move elsewhere both succeed. */
  update(id: string, expectedRevision: number, text: MembershipText): void {
    checkRevision(this.require(id), expectedRevision)
    this.scope.db
      .prepare(
        `UPDATE memberships SET purpose = ?, label = ?, note = ?, revision = revision + 1,
           updated_at = ? WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(
        text.purpose,
        text.label,
        text.note,
        this.scope.now(),
        OWNING_HOST,
        this.scope.projectKey,
        id
      )
  }

  /** Puts a member after another one, or first when `after` is null. */
  move(id: string, expectedRevision: number, after: string | null): void {
    const { collectionId } = this.require(id)
    this.collections.requireRevision(collectionId, expectedRevision)
    const { db, projectKey } = this.scope
    const others = db
      .prepare(
        `SELECT id FROM memberships
         WHERE host_id = ? AND project_key = ? AND collection_id = ? AND id <> ? ORDER BY position`
      )
      .all(OWNING_HOST, projectKey, collectionId, id)
      .map((row) => z.string().parse(row.id))
    const index = after === null ? -1 : others.indexOf(after)
    if (after !== null && index === -1) {
      throw new ReferenceRefusal('not_found')
    }
    const place = db.prepare(
      'UPDATE memberships SET position = ? WHERE host_id = ? AND project_key = ? AND id = ?'
    )
    for (const [position, member] of others.toSpliced(index + 1, 0, id).entries()) {
      place.run(position, OWNING_HOST, projectKey, member)
    }
    this.collections.touch(collectionId)
  }

  remove(id: string, expectedRevision: number): void {
    const { collectionId } = checkRevision(this.require(id), expectedRevision)
    this.scope.db
      .prepare('DELETE FROM memberships WHERE host_id = ? AND project_key = ? AND id = ?')
      .run(OWNING_HOST, this.scope.projectKey, id)
    this.collections.touch(collectionId)
  }
}
