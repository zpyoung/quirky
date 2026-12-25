import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** Names this database's positions. A new database starts over, so an old cursor can't continue. */
export const RUN_LIVE_EPOCH = 'run_live_epoch'

/** Stands in for a stage ID in the row of the run itself. */
const RUN_ROW = ''

/**
 * `progress` never counts a cost change, so a reader without costs can't see that one happened.
 * `total` counts both. Positions are per run, so they say nothing about other runs or projects.
 */
type PositionKind = 'progress' | 'total'

type Place = { project: string; run: string; stage: string }

function movePosition({ project, run, stage }: Place, isProgress: boolean): string {
  return `
  INSERT INTO run_live_positions(project_key, run_id, stage_id, progress, total)
    SELECT ${project}, ${run}, ${stage},
           ${isProgress ? 'COALESCE(MAX(progress), 0) + 1' : '0'}, COALESCE(MAX(total), 0) + 1
    FROM run_live_positions
    WHERE project_key = ${project} AND run_id = ${run}
    ON CONFLICT(project_key, run_id, stage_id) DO UPDATE SET
      ${isProgress ? 'progress = excluded.progress,' : ''} total = excluded.total;`
}

function noteChange({ project, run, stage }: Place, isProgress: boolean): string {
  return `
  INSERT INTO run_live_changes(project_key, run_id, stage_id, has_progress, has_cost)
    VALUES (${project}, ${run}, ${stage}, ${isProgress ? '1, 0' : '0, 1'})
    ON CONFLICT(project_key, run_id, stage_id) DO UPDATE SET
      has_progress = MAX(has_progress, excluded.has_progress),
      has_cost = MAX(has_cost, excluded.has_cost);`
}

/** Shows that a run or one of its stages progressed. */
function progressed(stage: string): string {
  const place = { project: 'NEW.project_key', run: 'NEW.run_id', stage }
  return movePosition(place, true) + noteChange(place, true)
}

/** Records the sessions whose cost, or whose split between stages, `settleRunCosts` checks next. */
function sessionsChanged(source: 'stage' | 'usage', sessions: string): string {
  return `
  INSERT INTO run_live_session_changes(source, project_key, session_id)
    SELECT '${source}', NEW.project_key, id FROM (${sessions}) WHERE id IS NOT NULL
    ON CONFLICT(source, project_key, session_id) DO NOTHING;`
}

const stageSessions = (row: 'NEW' | 'OLD') =>
  `SELECT json_extract(value, '$.sessionId') AS id, json_extract(value, '$.startedAt') AS startedAt
     FROM json_each(${row}.sessions_json)`

function differs(columns: string[]): string {
  const values = (row: string) => `(${columns.map((column) => `${row}.${column}`).join(', ')})`
  return `${values('OLD')} IS NOT ${values('NEW')}`
}

function trigger(name: string, event: string, when: string | null, body: string[]): string {
  return `CREATE TRIGGER IF NOT EXISTS run_live_${name} AFTER ${event}
${when ? `WHEN ${when} ` : ''}BEGIN${body.join('')}
END;`
}

const RUN = `'${RUN_ROW}'`

/** Triggers, so that no writer can change a run without moving its position in the same commit. */
export const RUN_LIVE_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS run_live_positions (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  progress INTEGER NOT NULL,
  total INTEGER NOT NULL,
  PRIMARY KEY (project_key, run_id, stage_id)
) STRICT;
CREATE TABLE IF NOT EXISTS run_live_changes (
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  has_progress INTEGER NOT NULL,
  has_cost INTEGER NOT NULL,
  PRIMARY KEY (project_key, run_id, stage_id)
) STRICT;
CREATE TABLE IF NOT EXISTS run_live_session_changes (
  source TEXT NOT NULL,
  project_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  PRIMARY KEY (source, project_key, session_id)
) STRICT;
CREATE INDEX IF NOT EXISTS run_events_by_run ON run_events(project_key, run_id, seq);`,
  trigger('run_added', 'INSERT ON runs', null, [progressed(RUN)]),
  trigger(
    'run_changed',
    'UPDATE ON runs',
    differs(['status', 'current_stage_id', 'revision', 'updated_at', 'finished_at', 'archived_at']),
    [progressed(RUN)]
  ),
  trigger('event_added', 'INSERT ON run_events', null, [progressed(RUN)]),
  trigger('stage_added', 'INSERT ON run_history_stages', null, [progressed('NEW.stage_id')]),
  trigger(
    'stage_changed',
    'UPDATE ON run_history_stages',
    differs([
      'ordinal',
      'name',
      'status',
      'attempts',
      'round',
      'opened_at',
      'finished_at',
      'gates_json',
      'checks_json',
      'sessions_json',
      'decisions_json'
    ]),
    [progressed('NEW.stage_id')]
  ),
  trigger('sessions_added', 'INSERT ON run_history_stages', null, [
    sessionsChanged('stage', stageSessions('NEW'))
  ]),
  trigger('sessions_changed', 'UPDATE ON run_history_stages', differs(['sessions_json']), [
    sessionsChanged('stage', `${stageSessions('NEW')} EXCEPT ${stageSessions('OLD')}`),
    sessionsChanged('stage', `${stageSessions('OLD')} EXCEPT ${stageSessions('NEW')}`)
  ]),
  trigger('usage_added', 'INSERT ON usage_samples', null, [
    sessionsChanged('usage', 'SELECT NEW.session_id AS id')
  ]),
  trigger(
    'usage_corrected',
    'UPDATE ON usage_samples',
    differs(['captured_at', 'micros', 'currency', 'quality']),
    [sessionsChanged('usage', 'SELECT NEW.session_id AS id')]
  )
].join('\n')

/** Moves the cost position of each stage and its run, and leaves their progress alone. */
export function moveCostPositions(
  db: DatabaseSync,
  stages: readonly { projectKey: string; runId: string; stageId: string }[]
): void {
  const place = { project: '?1', run: '?2', stage: '?3' }
  const move = db.prepare(movePosition(place, false))
  const note = db.prepare(noteChange(place, false))
  const places = new Map<string, [string, string, string]>()
  for (const { projectKey, runId, stageId } of stages) {
    for (const row of [RUN_ROW, stageId]) {
      places.set(JSON.stringify([projectKey, runId, row]), [projectKey, runId, row])
    }
  }
  for (const values of places.values()) {
    move.run(...values)
    note.run(...values)
  }
}

const changeRows = z.array(
  z.object({
    projectKey: z.string(),
    runId: z.string(),
    /** Null for a change to the run itself. */
    ordinal: z.number().nullable(),
    /** The length of the stage's longest list of checks, sessions or decisions. */
    items: z.number().nullable(),
    hasProgress: z.number().transform(Boolean),
    hasCost: z.number().transform(Boolean)
  })
)
export type RunLiveChange = z.infer<typeof changeRows>[number]

/** What changed since the last call. Call it inside the transaction that commits the changes. */
export function takeRunLiveChanges(db: DatabaseSync): RunLiveChange[] {
  const changes = changeRows.parse(
    db
      .prepare(
        `SELECT project_key AS projectKey, run_id AS runId, stage.ordinal AS ordinal,
                MAX(json_array_length(checks_json), json_array_length(sessions_json),
                    json_array_length(decisions_json)) AS items,
                has_progress AS hasProgress, has_cost AS hasCost
         FROM run_live_changes
         LEFT JOIN run_history_stages AS stage USING (project_key, run_id, stage_id)`
      )
      .all()
  )
  if (changes.length > 0) {
    db.exec('DELETE FROM run_live_changes')
  }
  return changes
}

const positionRows = z.array(z.object({ stageId: z.string(), position: z.number() }))

/** Where each part of a run last changed. A run from before positions existed is at zero. */
export function readRunPositions(
  db: DatabaseSync,
  projectKey: string,
  runId: string,
  kind: PositionKind
): { run: number; newest: number; stage: (stageId: string) => number } {
  const rows = positionRows.parse(
    db
      .prepare(
        `SELECT stage_id AS stageId, ${kind} AS position FROM run_live_positions
         WHERE project_key = ? AND run_id = ?`
      )
      .all(projectKey, runId)
  )
  const positions = new Map(rows.map(({ stageId, position }) => [stageId, position]))
  const stage = (stageId: string) => positions.get(stageId) ?? 0
  return { run: stage(RUN_ROW), newest: Math.max(0, ...positions.values()), stage }
}
