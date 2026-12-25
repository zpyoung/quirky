import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  associationSchema,
  inheritedPlaceSchema,
  linkedPlaceSchema,
  SUBJECT_NAMESPACE,
  type Association,
  type AssociationTarget,
  type InheritedPlace,
  type LinkedPlace,
  type SubjectReference
} from '../association'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST } from '../resource-entry'
import type { Receipt } from './operation-receipts'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import { UnsupportedStoreVersion, type StoreScope } from './resources-db'
import { checkRevision } from './revision-conflict'

const MAX_LINKS_OF_ONE = 50
const ASSOCIATION_VERSION = 1

const rowSchema = z.object({
  version: z.number(),
  id: z.string(),
  resource_id: z.string().nullable(),
  collection_id: z.string().nullable(),
  target_host_id: z.string(),
  target_namespace: z.string(),
  target_kind: z.string(),
  target_id: z.string(),
  target_name: z.string(),
  purpose: z.string(),
  note: z.string().nullable(),
  revision: z.number(),
  created_at: z.number(),
  updated_at: z.number()
})
const totalSchema = z.object({ total: z.number() })
const textSchema = z.object({
  id: z.string(),
  targetName: z.string(),
  purpose: z.string(),
  note: z.string().nullable()
})
const namedSchema = z.object({ id: z.string(), name: z.string() })

export type AssociationText = Pick<Association, 'purpose' | 'note'>
type Page = { limit: number; cursor?: string }
type TargetReference = Pick<AssociationTarget, 'hostId' | 'namespace' | 'kind' | 'id'>

/** Links between saved things and work. Writing one never touches the work it names. */
export class AssociationStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  private readonly read = (row: unknown): Association => {
    const value = rowSchema.parse(row)
    if (value.version > ASSOCIATION_VERSION) {
      throw new UnsupportedStoreVersion(value.version)
    }
    const { projectKey } = this.scope
    return associationSchema.parse({
      version: value.version,
      id: value.id,
      subject: {
        hostId: OWNING_HOST,
        namespace: SUBJECT_NAMESPACE,
        projectKey,
        ...(value.resource_id
          ? { kind: 'resource', id: value.resource_id }
          : { kind: 'collection', id: value.collection_id })
      },
      target: {
        hostId: value.target_host_id,
        namespace: value.target_namespace,
        projectKey,
        kind: value.target_kind,
        id: value.target_id,
        name: value.target_name
      },
      purpose: value.purpose,
      note: value.note,
      revision: value.revision,
      createdAt: value.created_at,
      updatedAt: value.updated_at
    })
  }

  /** Oldest first, so an edit never moves one between pages. */
  private page(where: string, values: string[], { limit, cursor }: Page) {
    const { db, projectKey } = this.scope
    const [createdAt, , after] = cursor ? readPageCursor(cursor) : [-1, 0, '']
    const matching = `FROM associations WHERE host_id = ? AND project_key = ? AND ${where}`
    const rows = db
      .prepare(`SELECT * ${matching} AND (created_at, id) > (?, ?) ORDER BY created_at, id LIMIT ?`)
      .all(OWNING_HOST, projectKey, ...values, createdAt, after, limit + 1)
      .map(this.read)
    const items = rows.slice(0, limit)
    const last = rows.length > limit ? items.at(-1) : undefined
    return {
      items,
      total: totalSchema.parse(
        db.prepare(`SELECT COUNT(*) AS total ${matching}`).get(OWNING_HOST, projectKey, ...values)
      ).total,
      nextCursor: last ? writePageCursor([last.createdAt, 0, last.id]) : null
    }
  }

  ofSubject({ kind, id }: SubjectReference, page: Page) {
    return this.page(`${kind}_id = ?`, [id], page)
  }

  ofTarget({ hostId, namespace, kind, id }: TargetReference, page: Page) {
    return this.page(
      'target_kind = ? AND target_id = ? AND target_host_id = ? AND target_namespace = ?',
      [kind, id, hostId, namespace],
      page
    )
  }

  /** Everything already linked to a target, in no particular order. */
  subjectsOf({ hostId, namespace, kind, id }: TargetReference): string[] {
    return this.scope.db
      .prepare(
        `SELECT COALESCE(resource_id, collection_id) AS id FROM associations
         WHERE host_id = ? AND project_key = ? AND target_kind = ? AND target_id = ?
           AND target_host_id = ? AND target_namespace = ?`
      )
      .all(OWNING_HOST, this.scope.projectKey, kind, id, hostId, namespace)
      .map((row) => z.string().parse(row.id))
  }

  require(id: string): Association {
    const row = this.scope.db
      .prepare('SELECT * FROM associations WHERE host_id = ? AND project_key = ? AND id = ?')
      .get(OWNING_HOST, this.scope.projectKey, id)
    if (!row) {
      throw new ReferenceRefusal('not_found')
    }
    return this.read(row)
  }

  /** The links of these resources and collections themselves, not of what contains them. */
  placesOf(ids: string[]): LinkedPlace[] {
    return this.scope.db
      .prepare(
        `SELECT id, resource_id, collection_id, target_kind AS kind, target_name AS name
         FROM associations WHERE host_id = ? AND project_key = ?
           AND (resource_id IN (SELECT value FROM json_each(?))
             OR collection_id IN (SELECT value FROM json_each(?)))
         ORDER BY created_at, id`
      )
      .all(OWNING_HOST, this.scope.projectKey, JSON.stringify(ids), JSON.stringify(ids))
      .map(({ id, resource_id: resource, collection_id: collection, kind, name }) =>
        linkedPlaceSchema.parse({
          id,
          subject: resource
            ? { kind: 'resource', id: resource }
            : { kind: 'collection', id: collection },
          kind,
          name
        })
      )
  }

  /** Places that only use a resource through one of its collections, each once. */
  inheritedPlacesOf(resourceIds: string[]): InheritedPlace[] {
    return this.scope.db
      .prepare(
        `SELECT id, resource_id AS resourceId, target_kind AS kind, target_name AS name,
           MIN(membership_id IS NOT NULL) AS inherited
         FROM resource_associations WHERE host_id = ? AND project_key = ?
           AND resource_id IN (SELECT value FROM json_each(?))
         GROUP BY resource_id, target_host_id, target_kind, target_id
         HAVING inherited = 1 ORDER BY target_name COLLATE NOCASE, target_id`
      )
      .all(OWNING_HOST, this.scope.projectKey, JSON.stringify(resourceIds))
      .map(({ inherited: _inherited, ...place }) => inheritedPlaceSchema.parse(place))
  }

  /** What its own links and those of its collections say about a resource. */
  textsOf(resourceId: string): z.infer<typeof textSchema>[] {
    return this.scope.db
      .prepare(
        `SELECT id, target_name AS targetName, purpose, note FROM resource_associations
         WHERE host_id = ? AND project_key = ? AND resource_id = ? ORDER BY created_at, id`
      )
      .all(OWNING_HOST, this.scope.projectKey, resourceId)
      .map((row) => textSchema.parse({ ...row }))
  }

  /** The Workstreams that something here is linked to. */
  workstreams(): { id: string; name: string }[] {
    return this.scope.db
      .prepare(
        `SELECT target_id AS id, target_name AS name FROM associations
         WHERE host_id = ? AND project_key = ? AND target_kind = 'workstream'
         GROUP BY target_id ORDER BY target_name COLLATE NOCASE, target_id LIMIT 200`
      )
      .all(OWNING_HOST, this.scope.projectKey)
      .map((row) => namedSchema.parse({ ...row }))
  }

  /** A second link between the same two answers with the first and leaves its text alone. */
  link(subject: SubjectReference, target: AssociationTarget, text: AssociationText): Receipt {
    const { db, projectKey, now } = this.scope
    const earlier = db
      .prepare(
        `SELECT id FROM associations WHERE host_id = ? AND project_key = ?
           AND ${subject.kind}_id = ? AND target_host_id = ? AND target_namespace = ?
           AND target_kind = ? AND target_id = ?`
      )
      .get(
        OWNING_HOST,
        projectKey,
        subject.id,
        target.hostId,
        target.namespace,
        target.kind,
        target.id
      )
    if (earlier) {
      return { subjectId: z.string().parse(earlier.id), outcome: 'exists' }
    }
    if (this.ofSubject(subject, { limit: 1 }).total >= MAX_LINKS_OF_ONE) {
      throw new ReferenceRefusal('too_many_links')
    }
    const id = `lnk_${randomUUID()}`
    const at = now()
    db.prepare(
      `INSERT INTO associations(host_id, project_key, id, version, ${subject.kind}_id,
         target_host_id, target_namespace, target_kind, target_id, target_name, purpose, note,
         revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      OWNING_HOST,
      projectKey,
      id,
      ASSOCIATION_VERSION,
      subject.id,
      target.hostId,
      target.namespace,
      target.kind,
      target.id,
      target.name,
      text.purpose,
      text.note,
      at,
      at
    )
    return { subjectId: id, outcome: 'linked' }
  }

  update(id: string, expectedRevision: number, { purpose, note }: AssociationText): void {
    checkRevision(this.require(id), expectedRevision)
    this.scope.db
      .prepare(
        `UPDATE associations SET purpose = ?, note = ?, revision = revision + 1, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(purpose, note, this.scope.now(), OWNING_HOST, this.scope.projectKey, id)
  }

  remove(id: string, expectedRevision: number): void {
    checkRevision(this.require(id), expectedRevision)
    this.scope.db
      .prepare('DELETE FROM associations WHERE host_id = ? AND project_key = ? AND id = ?')
      .run(OWNING_HOST, this.scope.projectKey, id)
  }
}
