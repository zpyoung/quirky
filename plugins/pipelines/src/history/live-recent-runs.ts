import { z } from 'zod'
import type { PipelinesDb } from '../store/pipelines-db'
import type { LiveRunRecords } from './live-run-records'

/** The only key: `recent-runs` lists one project's runs, whichever run changed last. */
export const RECENT_RUNS_KEY = 'recent'
/** Enough to find a run on a small screen. The rest are in `runs.list`. */
export const RECENT_RUNS_LIMIT = 20

const runRows = z.array(
  z.object({
    runId: z.string(),
    pipelineName: z.string(),
    oneOff: z.number().transform(Boolean),
    status: z.string(),
    stageName: z.string().nullable(),
    pendingDecision: z.string().nullable(),
    done: z.number(),
    total: z.number(),
    startedAt: z.string(),
    updatedAt: z.string(),
    finishedAt: z.string().nullable()
  })
)

/** The project's newest runs without costs, so that a small screen can pick one to follow. */
export function readRecentRuns(
  store: PipelinesDb,
  projectKey: string,
  key: string
): LiveRunRecords | null {
  if (key !== RECENT_RUNS_KEY) {
    return null
  }
  const runs = runRows.parse(
    store.db
      .prepare(
        `SELECT run_id AS runId, pipeline_name AS pipelineName, one_off AS oneOff, runs.status,
                (SELECT name FROM run_history_stages AS stage
                 WHERE stage.project_key = runs.project_key AND stage.run_id = runs.run_id
                   AND stage_id = runs.current_stage_id) AS stageName,
                (SELECT json_extract(value, '$.kind')
                 FROM run_history_stages AS stage, json_each(stage.decisions_json)
                 WHERE stage.project_key = runs.project_key AND stage.run_id = runs.run_id
                   AND json_extract(value, '$.state') = 'pending'
                 ORDER BY ordinal LIMIT 1) AS pendingDecision,
                (SELECT COUNT(*) FROM run_history_stages AS stage
                 WHERE stage.project_key = runs.project_key AND stage.run_id = runs.run_id
                   AND stage.status IN ('passed', 'skipped')) AS done,
                (SELECT COUNT(*) FROM run_history_stages AS stage
                 WHERE stage.project_key = runs.project_key AND stage.run_id = runs.run_id) AS total,
                started_at AS startedAt, updated_at AS updatedAt, finished_at AS finishedAt
         FROM runs WHERE project_key = ?
         ORDER BY updated_at DESC, run_id DESC LIMIT ?`
      )
      .all(projectKey, RECENT_RUNS_LIMIT)
  )
  // Positions only grow and are never pruned, so their sum moves with every change to any run.
  const { revision } = z.object({ revision: z.number() }).parse(
    store.db
      .prepare(
        `SELECT COALESCE(SUM(newest), 0) AS revision FROM (
           SELECT MAX(progress) AS newest FROM run_live_positions
           WHERE project_key = ? GROUP BY run_id
         )`
      )
      .get(projectKey)
  )
  return {
    revision,
    // Named by place, so a run that drops off the list needs no removal.
    records: runs.map(({ done, total, ...run }, index) => ({
      id: `recent.${index}`,
      position: revision,
      value: { ...run, progress: { done, total } }
    })),
    cost: null,
    startedAt: null
  }
}
