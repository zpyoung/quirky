import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { usageSessionKeys } from '../history/usage-cost-rollup'
import { moveCostPositions } from './run-live-positions'

const sessionChangeRows = z.array(
  z.object({ source: z.enum(['stage', 'usage']), projectKey: z.string(), sessionId: z.string() })
)
const stageSessionRows = z.array(
  z.object({
    projectKey: z.string(),
    runId: z.string(),
    stageId: z.string(),
    sessionId: z.string()
  })
)

/**
 * Moves the cost position of each stage that worked with a session whose usage or stages changed.
 * Usage names a session by a digest that SQL can't compute, so triggers only record the session.
 * Call it inside the transaction that commits the changes.
 */
export function settleRunCosts(db: DatabaseSync): void {
  const changes = sessionChangeRows.parse(
    db
      .prepare(
        `SELECT source, project_key AS projectKey, session_id AS sessionId
         FROM run_live_session_changes`
      )
      .all()
  )
  if (changes.length === 0) {
    return
  }
  db.exec('DELETE FROM run_live_session_changes')
  const keyOf = (projectKey: string, sessionId: string) => JSON.stringify([projectKey, sessionId])
  const usage = changes.filter(({ source }) => source === 'usage')
  const usageKeys = new Set(usage.map(({ sessionId }) => sessionId))
  const usageProjects = [...new Set(usage.map(({ projectKey }) => projectKey))]
  const regrouped = new Set(
    changes
      .filter(({ source }) => source === 'stage')
      .map(({ projectKey, sessionId }) => keyOf(projectKey, sessionId))
  )
  const uses = stageSessionRows.parse(
    db
      .prepare(
        `SELECT DISTINCT stage.project_key AS projectKey, stage.run_id AS runId,
                stage.stage_id AS stageId,
                json_extract(session.value, '$.sessionId') AS sessionId
         FROM run_history_stages AS stage, json_each(stage.sessions_json) AS session`
      )
      .all()
  )
  const hasNewUsage = new Map<string, boolean>()
  const moved = uses.filter(({ projectKey, sessionId }) => {
    if (!hasNewUsage.has(sessionId)) {
      const keys = usageSessionKeys(sessionId, usageProjects)
      hasNewUsage.set(
        sessionId,
        keys.some((key) => usageKeys.has(key))
      )
    }
    return hasNewUsage.get(sessionId) || regrouped.has(keyOf(projectKey, sessionId))
  })
  moveCostPositions(db, moved)
}
