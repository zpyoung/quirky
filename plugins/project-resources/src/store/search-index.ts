import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { OWNING_HOST, type ResourceEntry } from '../resource-entry'
import type { SavedRoute } from '../resource-route'
import { fold } from '../search-text'
import { MembershipStore } from './membership-store'
import { CollectionStore } from './collection-store'
import { ResourceStore } from './resource-store'

/** What a match was found in. `use` is text that belongs to one collection. */
export const searchFieldSchema = z.enum(['name', 'address', 'text', 'note', 'use'])
export type SearchField = z.infer<typeof searchFieldSchema>

const fieldsSchema = z.array(z.tuple([searchFieldSchema, z.string().nullable(), z.string()]))
const rowSchema = z.object({
  project_key: z.string(),
  resource_id: z.string(),
  fields_json: z.string(),
  folded: z.string(),
  created_at: z.number()
})

export type IndexedText = {
  field: SearchField
  /** The use it belongs to, or null when every use shows it. */
  membershipId: string | null
  text: string
  folded: string
}
export type IndexedResource = {
  projectKey: string
  id: string
  createdAt: number
  texts: IndexedText[]
}
/** Limits a search to one place. Consumers add kinds, and a kind with no records matches nothing. */
export type Association = { kind: string; id: string }

/** A worktree key and a handle stay out, because paired devices must not learn either. */
function textsOf(
  { source, user, guidance, excerpt }: ResourceEntry,
  memberships: MembershipStore,
  id: string
): z.infer<typeof fieldsSchema> {
  const texts: [SearchField, string | null, string | null | undefined][] = [
    ['name', null, user.label],
    ['name', null, source.name],
    ['address', null, 'url' in source ? source.url : null],
    ['address', null, 'path' in source ? source.path : null],
    ['text', null, 'text' in source ? source.text : null],
    ['text', null, excerpt],
    ['note', null, guidance?.description],
    ['note', null, guidance?.assumption],
    ['note', null, guidance?.sourceRevision],
    ...memberships
      .textsOf(id)
      .flatMap(({ membershipId, collectionName, purpose, label, note }) =>
        [label, collectionName, purpose, note].map((text): [SearchField, string, string | null] => [
          'use',
          membershipId,
          text
        ])
      )
  ]
  return texts.flatMap(([field, membershipId, text]) => (text ? [[field, membershipId, text]] : []))
}

/** Every statement is limited to the projects it is given, before anything is matched or counted. */
export class SearchIndex {
  private readonly db: DatabaseSync
  private readonly projects: string

  constructor(db: DatabaseSync, projectKeys: string[]) {
    this.db = db
    this.projects = JSON.stringify(projectKeys)
  }

  private missing(limit: number) {
    return this.db
      .prepare(
        `SELECT r.project_key, r.id FROM resources r
         WHERE r.host_id = ? AND r.project_key IN (SELECT value FROM json_each(?))
           AND NOT EXISTS (SELECT 1 FROM search_index i WHERE i.host_id = r.host_id
             AND i.project_key = r.project_key AND i.resource_id = r.id)
         LIMIT ?`
      )
      .all(OWNING_HOST, this.projects, limit)
      .map((row) => z.object({ project_key: z.string(), id: z.string() }).parse(row))
  }

  isComplete(): boolean {
    return this.missing(1).length === 0
  }

  /** Indexes what was added or changed since the last search. */
  complete(): void {
    const insert = this.db.prepare(
      `INSERT INTO search_index(host_id, project_key, resource_id, fields_json, folded)
       VALUES (?, ?, ?, ?, ?)`
    )
    for (const { project_key: projectKey, id } of this.missing(-1)) {
      const scope = { db: this.db, projectKey, now: Date.now }
      const memberships = new MembershipStore(scope, new CollectionStore(scope))
      const texts = textsOf(new ResourceStore(scope).require(id), memberships, id)
      insert.run(
        OWNING_HOST,
        projectKey,
        id,
        JSON.stringify(texts),
        texts.map(([, , text]) => fold(text)).join('\n')
      )
    }
  }

  /** The resources that have every word somewhere, in no particular order. */
  having(words: string[], association: Association | null): IndexedResource[] {
    return this.db
      .prepare(
        `SELECT i.project_key, i.resource_id, i.fields_json, i.folded, r.created_at
         FROM search_index i JOIN resources r
           ON r.host_id = i.host_id AND r.project_key = i.project_key AND r.id = i.resource_id
         WHERE i.host_id = ? AND i.project_key IN (SELECT value FROM json_each(?))
           AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(i.folded, value) = 0)
           AND CASE ?
             WHEN '' THEN 1
             WHEN 'collection' THEN EXISTS (SELECT 1 FROM memberships m
               WHERE m.host_id = i.host_id AND m.project_key = i.project_key
                 AND m.resource_id = i.resource_id AND m.collection_id = ?)
             WHEN 'workspace' THEN json_extract(r.source_json, '$.workspaceKey') = ?
             ELSE 0 END`
      )
      .all(
        OWNING_HOST,
        this.projects,
        JSON.stringify(words),
        association?.kind ?? '',
        association?.id ?? '',
        association?.id ?? ''
      )
      .map((row) => {
        const value = rowSchema.parse(row)
        const folded = value.folded.split('\n')
        return {
          projectKey: value.project_key,
          id: value.resource_id,
          createdAt: value.created_at,
          texts: fieldsSchema
            .parse(JSON.parse(value.fields_json))
            .map(([field, membershipId, text], index) => ({
              field,
              membershipId,
              text,
              folded: folded[index] ?? ''
            }))
        }
      })
  }

  /** Null when nothing is there, and also when it is in a project that was not given. */
  resolve({ of, id }: SavedRoute): {
    projectKey: string
    resourceId: string
    membershipId: string | null
  } | null {
    const row = this.db
      .prepare(
        of === 'membership'
          ? `SELECT project_key, resource_id FROM memberships
             WHERE host_id = ? AND project_key IN (SELECT value FROM json_each(?)) AND id = ?`
          : `SELECT project_key, id AS resource_id FROM resources
             WHERE host_id = ? AND project_key IN (SELECT value FROM json_each(?)) AND id = ?`
      )
      .get(OWNING_HOST, this.projects, id)
    if (!row) {
      return null
    }
    const found = z.object({ project_key: z.string(), resource_id: z.string() }).parse(row)
    return {
      projectKey: found.project_key,
      resourceId: found.resource_id,
      membershipId: of === 'membership' ? id : null
    }
  }
}
