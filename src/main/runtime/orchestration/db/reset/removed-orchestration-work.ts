import type { OrchestrationDb } from '../orchestration-db'
import type { RemovedOrchestrationWork } from '../../../../../shared/orchestration-removed-work'

const REMOVED_ROW_LIMIT = 100

export function readRemovedOrchestrationWork(
  db: OrchestrationDb,
  runId: string
): RemovedOrchestrationWork {
  const counts = db.db
    .prepare(
      `SELECT COUNT(*) FILTER (WHERE kind = 'task') AS tasks,
            COUNT(*) FILTER (WHERE kind = 'dispatch') AS dispatches
     FROM removed_orchestration_work WHERE run_id = ?`
    )
    .get(runId)
  const recent: RemovedOrchestrationWork['recent'] = []
  for (const { id, kind, removed_at } of db.db
    .prepare(
      `SELECT id, kind, removed_at FROM removed_orchestration_work WHERE run_id = ?
     ORDER BY removed_at DESC, id DESC LIMIT ?`
    )
    .iterate(runId, REMOVED_ROW_LIMIT)) {
    if (
      typeof id === 'string' &&
      typeof removed_at === 'string' &&
      (kind === 'task' || kind === 'dispatch')
    ) {
      recent.push({ id, kind, removedAt: removed_at })
    }
  }
  return { tasks: Number(counts?.tasks ?? 0), dispatches: Number(counts?.dispatches ?? 0), recent }
}
