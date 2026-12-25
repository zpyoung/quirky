import { z } from 'zod'
import type { EvaluationsDb } from '../store/evaluations-db'
import type { HeldRecord } from './work-evidence-store'

const workspaceRow = z.object({ path: z.string(), place: z.string().nullable() })
const reviewRow = z.object({ place: z.string().nullable(), session: z.string().nullable() })

/**
 * Whether a chat worked on one of this plugin's own experiments, in a folder that was made for it.
 * Such a folder can be opened in another project too. The ID of a folder workspace names no path, so
 * a person's attempt in one can't be told from other work.
 */
export function evaluationChats({
  db
}: EvaluationsDb): (record: Pick<HeldRecord, 'run'>) => boolean {
  const folders = db
    .prepare('SELECT path, host_workspace_id AS place FROM dataset_workspaces')
    .all()
    .map((row) => workspaceRow.parse(row))
  const reviews = db
    .prepare(
      `SELECT host_workspace_id AS place, session_id AS session FROM reviewer_reviews
       WHERE host_workspace_id IS NOT NULL OR session_id IS NOT NULL`
    )
    .all()
    .map((row) => reviewRow.parse(row))
  const places = new Set([...folders, ...reviews].flatMap(({ place }) => place ?? []))
  const sessions = new Set(reviews.flatMap(({ session }) => session ?? []))
  const isInFolder = (path: string) =>
    folders.some((folder) => path === folder.path || path.startsWith(`${folder.path}/`))
  return ({ run: { sessionId, workspaceId } }) => {
    if (sessionId !== null && sessions.has(sessionId)) {
      return true
    }
    if (workspaceId === null) {
      return false
    }
    const id = workspaceId.replace(/^(folder|worktree):/, '')
    const pathAt = id.indexOf('::')
    return (
      places.has(workspaceId) ||
      places.has(id) ||
      (pathAt !== -1 && isInFolder(id.slice(pathAt + 2)))
    )
  }
}
