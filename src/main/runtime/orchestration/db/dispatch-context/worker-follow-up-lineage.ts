import type { OrchestrationDb } from '../orchestration-db'

/** An old Dispatch remains an address for the latest attempt in its follow-up chain. */
export function latestWorkerFollowUp(db: OrchestrationDb, dispatchId: string): string {
  const row = db.db
    .prepare(
      `WITH RECURSIVE lineage(id) AS (
       SELECT ?
       UNION
       SELECT next.id FROM dispatch_contexts next JOIN lineage ON next.follow_up_of = lineage.id
     )
     SELECT id FROM lineage WHERE NOT EXISTS (
       SELECT 1 FROM dispatch_contexts next WHERE next.follow_up_of = lineage.id
     )`
    )
    .get(dispatchId)
  return typeof row?.id === 'string' ? row.id : dispatchId
}
