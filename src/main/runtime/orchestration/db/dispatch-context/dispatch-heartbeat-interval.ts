import type { OrchestrationDb } from '../orchestration-db'

/**
 * The heartbeat interval each Dispatch was briefed with, so a setting changed mid-run judges a
 * worker by what it was told. Null minutes means it was told heartbeats are off.
 */
export const DISPATCH_HEARTBEAT_INTERVALS_SQL = `
  CREATE TABLE IF NOT EXISTS dispatch_heartbeat_intervals (
    dispatch_id TEXT PRIMARY KEY,
    minutes     INTEGER
  );
  CREATE TRIGGER IF NOT EXISTS trg_dispatches_delete_heartbeat_interval
  AFTER DELETE ON dispatch_contexts
  BEGIN
    DELETE FROM dispatch_heartbeat_intervals WHERE dispatch_id = OLD.id;
  END;`

/** Records the interval a Dispatch is briefed with and returns it; a failed write loses only the record. */
export function recordDispatchHeartbeatInterval(
  { db }: OrchestrationDb,
  dispatchId: string,
  minutes: number | null
): number | null {
  try {
    db.prepare(
      `INSERT INTO dispatch_heartbeat_intervals (dispatch_id, minutes) VALUES (?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET minutes = excluded.minutes`
    ).run(dispatchId, minutes)
  } catch (error) {
    console.warn('[orchestration] could not record a dispatch heartbeat interval', {
      dispatchId,
      error
    })
  }
  return minutes
}

export type QuietDispatch = {
  id: string
  taskId: string
  handle: string | null
  /** How long it has been quiet at least: its interval times the missed heartbeats. */
  quietMinutes: number
}

const QUIET_DISPATCHES_SQL = `
  SELECT d.id, d.task_id, d.assignee_handle, COALESCE(h.minutes, ?2) * ?3 AS quiet_minutes
  FROM dispatch_contexts d
  LEFT JOIN dispatch_heartbeat_intervals h ON h.dispatch_id = d.id
  WHERE d.status = 'dispatched' AND d.dispatched_at IS NOT NULL
    AND (?4 IS NULL OR d.run_id = ?4)
    AND (CASE WHEN h.dispatch_id IS NULL THEN ?2 ELSE h.minutes END) IS NOT NULL
    AND julianday(d.dispatched_at) < julianday(?1) - COALESCE(h.minutes, ?2) * ?3 / 1440.0
    AND (d.last_heartbeat_at IS NULL
      OR julianday(d.last_heartbeat_at) < julianday(?1) - COALESCE(h.minutes, ?2) * ?3 / 1440.0)`

/**
 * Dispatched workers that sent nothing for `missedHeartbeats` of the intervals they were briefed
 * with. One briefed before intervals were recorded is judged by `currentMinutes`; one briefed with
 * heartbeats off is never quiet.
 */
export function listQuietDispatches(
  { db }: OrchestrationDb,
  params: {
    runId?: string
    currentMinutes: number | null
    missedHeartbeats: number
    now?: Date
  }
): QuietDispatch[] {
  const now = params.now ?? new Date()
  return db
    .prepare(QUIET_DISPATCHES_SQL)
    .all(now.toISOString(), params.currentMinutes, params.missedHeartbeats, params.runId ?? null)
    .map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      handle: row.assignee_handle === null ? null : String(row.assignee_handle),
      quietMinutes: Number(row.quiet_minutes)
    }))
}
