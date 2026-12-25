import { z } from 'zod'
import { OWNING_HOST } from '../resource-entry'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import type { StoreScope } from './resources-db'

const useSchema = z.object({
  id: z.string(),
  kind: z.enum(['collection', 'project', 'folder', 'worktree', 'workstream', 'session', 'loop']),
  placeId: z.string(),
  name: z.string(),
  membershipId: z.string().nullable(),
  associationId: z.string().nullable(),
  createdAt: z.number()
})
export type ResourceUse = z.infer<typeof useSchema>

/** Starts that are the entry themselves. A Workstream is normally linked like any other. */
const STARTED = `
  FROM start_resources r JOIN starts s
    ON s.host_id = r.host_id AND s.project_key = r.project_key AND s.id = r.start_id
  WHERE r.host_id = ? AND r.project_key = ? AND r.listed = 1 AND s.status = 'applied'
    AND NOT EXISTS (SELECT 1 FROM resource_associations a
      WHERE s.target = 'workstream' AND a.host_id = r.host_id AND a.project_key = r.project_key
        AND a.resource_id = r.resource_id AND a.target_kind = 'workstream'
        AND a.target_id = s.reference)`
const STARTED_KIND = `CASE s.target WHEN 'task' THEN 'session' WHEN 'investigation' THEN 'session'
    ELSE s.target END`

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
  GROUP BY target_host_id, target_kind, target_id
  UNION ALL
  SELECT s.id, ${STARTED_KIND}, COALESCE(s.reference, s.id), s.place_name, NULL, NULL, s.created_at
  ${STARTED} AND r.resource_id = ?`

const SHOWN_STARTS = 3
const startedUseSchema = useSchema
  .pick({ id: true, kind: true, placeId: true, name: true })
  .extend({ resourceId: z.string() })
export type StartedUse = z.infer<typeof startedUseSchema>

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

  /** The newest starts of each resource. `list` has every one. */
  startsOf(resourceIds: string[]): StartedUse[] {
    return this.scope.db
      .prepare(
        `SELECT id, kind, placeId, name, resourceId FROM (
           SELECT s.id AS id, ${STARTED_KIND} AS kind, COALESCE(s.reference, s.id) AS placeId,
             s.place_name AS name, r.resource_id AS resourceId, s.created_at AS createdAt,
             ROW_NUMBER() OVER (PARTITION BY r.resource_id ORDER BY s.created_at DESC, s.id DESC)
               AS place
           ${STARTED} AND r.resource_id IN (SELECT value FROM json_each(?)))
         WHERE place <= ${SHOWN_STARTS} ORDER BY createdAt DESC, id DESC`
      )
      .all(OWNING_HOST, this.scope.projectKey, JSON.stringify(resourceIds))
      .map((row) => startedUseSchema.parse({ ...row }))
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
      .all(...of, ...of, ...of, createdAt, after, input.limit + 1)
      .map((row) => useSchema.parse({ ...row }))
    const items = rows.slice(0, input.limit)
    const last = rows.length > input.limit ? items.at(-1) : undefined
    return {
      items,
      total: z
        .object({ total: z.number() })
        .parse(db.prepare(`SELECT COUNT(*) AS total FROM (${USES})`).get(...of, ...of, ...of))
        .total,
      nextCursor: last ? writePageCursor([last.createdAt, 0, last.id]) : null
    }
  }
}
