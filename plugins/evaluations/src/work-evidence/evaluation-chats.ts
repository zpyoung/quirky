import { z } from 'zod'
import type { EvaluationsDb } from '../store/evaluations-db'
import type { HeldRecord } from './work-evidence-store'

const row = z.object({ place: z.string().nullable(), session: z.string().nullable() })

/** Whether a chat worked on one of this project's own experiments, in a folder that was made for it. */
export function evaluationChats(
  { db }: EvaluationsDb,
  project: string
): (record: HeldRecord) => boolean {
  const rows = db
    .prepare(
      `SELECT host_workspace_id AS place, session_id AS session FROM reviewer_reviews
       WHERE project_key = ?1
       UNION SELECT workspace_id, NULL FROM dataset_workspaces WHERE project_key = ?1`
    )
    .all(project)
    .map((found) => row.parse(found))
  const places = new Set(rows.flatMap(({ place }) => place ?? []))
  const sessions = new Set(rows.flatMap(({ session }) => session ?? []))
  return ({ run }) =>
    (run.sessionId !== null && sessions.has(run.sessionId)) ||
    (run.workspaceId !== null &&
      (places.has(run.workspaceId) ||
        places.has(run.workspaceId.replace(/^(folder|worktree):/, ''))))
}
