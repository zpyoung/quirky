import { z } from 'zod'
import { OWNING_HOST } from '../resource-entry'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import type { StoreScope } from './resources-db'

const useSchema = z.object({
  id: z.string(),
  kind: z.enum(['collection', 'project', 'folder', 'worktree', 'workstream']),
  placeId: z.string(),
  name: z.string(),
  membershipId: z.string().nullable(),
  associationId: z.string().nullable(),
  createdAt: z.number()
})
export type ResourceUse = z.infer<typeof useSchema>

/**
 * A place linked both to the resource and to one of its collections counts once. SQLite takes the
 * other columns of a group from the row that has its minimum.
 */
const USES = `
  SELECT c.id AS id, 'collection' AS kind, c.id AS placeId, c.name AS name, m.id AS membershipId,
    NULL AS associationId, c.created_at AS createdAt
  FROM memberships m JOIN collections c
    ON c.host_id = m.host_id AND c.project_key = m.project_key AND c.id = m.collection_id
  WHERE m.host_id = ? AND m.project_key = ? AND m.resource_id = ?
  UNION ALL
  SELECT id, target_kind, target_id, target_name, membership_id, id, MIN(created_at)
  FROM resource_associations
  WHERE host_id = ? AND project_key = ? AND resource_id = ?
  GROUP BY target_host_id, target_kind, target_id`

/** Every collection and every piece of work in this scope that uses a resource. */
export class ResourceUses {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  /** Every Workstream that uses it, also through one of its collections. */
  workstreams(resourceId: string): string[] {
    return this.scope.db
      .prepare(
        `SELECT DISTINCT target_id AS id FROM resource_associations
         WHERE host_id = ? AND project_key = ? AND resource_id = ? AND target_kind = 'workstream'
         ORDER BY target_id`
      )
      .all(OWNING_HOST, this.scope.projectKey, resourceId)
      .map(({ id }) => z.string().parse(id))
  }

  /** Oldest first. A rename, a move or an edit never reorders them. */
  list(
    resourceId: string,
    input: { limit: number; cursor?: string }
  ): { items: ResourceUse[]; total: number; nextCursor: string | null } {
    const { db, projectKey } = this.scope
    const [createdAt, , after] = input.cursor ? readPageCursor(input.cursor) : [-1, 0, '']
    const of = [OWNING_HOST, projectKey, resourceId]
    const rows = db
      .prepare(
        `SELECT * FROM (${USES}) WHERE (createdAt, id) > (?, ?) ORDER BY createdAt, id LIMIT ?`
      )
      .all(...of, ...of, createdAt, after, input.limit + 1)
      .map((row) => useSchema.parse({ ...row }))
    const items = rows.slice(0, input.limit)
    const last = rows.length > input.limit ? items.at(-1) : undefined
    return {
      items,
      total: z
        .object({ total: z.number() })
        .parse(db.prepare(`SELECT COUNT(*) AS total FROM (${USES})`).get(...of, ...of)).total,
      nextCursor: last ? writePageCursor([last.createdAt, 0, last.id]) : null
    }
  }
}
