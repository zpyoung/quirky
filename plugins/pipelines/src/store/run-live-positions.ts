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

function moved(row: 'NEW' | 'OLD', stage: string, by: 'progress' | 'cost'): string {
  const isProgress = by === 'progress'
  return `
  INSERT INTO run_live_positions(project_key, run_id, stage_id, progress, total)
    SELECT ${row}.project_key, ${row}.run_id, ${stage},
           ${isProgress ? 'COALESCE(MAX(progress), 0) + 1' : '0'}, COALESCE(MAX(total), 0) + 1
    FROM run_live_positions
    WHERE project_key = ${row}.project_key AND run_id = ${row}.run_id
    ON CONFLICT(project_key, run_id, stage_id) DO UPDATE SET
      ${isProgress ? 'progress = excluded.progress,' : ''} total = excluded.total;
  INSERT INTO run_live_changes(project_key, run_id, stage_id, has_progress)
    VALUES (${row}.project_key, ${row}.run_id, ${stage}, ${isProgress ? 1 : 0})
    ON CONFLICT(project_key, run_id, stage_id) DO UPDATE SET
      has_progress = MAX(has_progress, excluded.has_progress);`
}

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
const costMoved = (row: 'NEW' | 'OLD') => [
  moved(row, RUN, 'cost'),
  moved(row, `COALESCE(${row}.stage_id, ${RUN})`, 'cost')
]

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
  PRIMARY KEY (project_key, run_id, stage_id)
) STRICT;
CREATE INDEX IF NOT EXISTS run_events_by_run ON run_events(project_key, run_id, seq);`,
  trigger('run_added', 'INSERT ON runs', null, [moved('NEW', RUN, 'progress')]),
  trigger(
    'run_changed',
    'UPDATE ON runs',
    differs(['status', 'current_stage_id', 'revision', 'updated_at', 'finished_at', 'archived_at']),
    [moved('NEW', RUN, 'progress')]
  ),
  trigger('event_added', 'INSERT ON run_events', null, [moved('NEW', RUN, 'progress')]),
  trigger('stage_added', 'INSERT ON run_history_stages', null, [
    moved('NEW', 'NEW.stage_id', 'progress')
  ]),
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
    [moved('NEW', 'NEW.stage_id', 'progress')]
  ),
  trigger('usage_added', 'INSERT ON usage_samples', 'NEW.run_id IS NOT NULL', costMoved('NEW')),
  trigger(
    'usage_corrected',
    'UPDATE ON usage_samples',
    `NEW.run_id IS NOT NULL AND ${differs(['run_id', 'stage_id', 'micros', 'currency', 'quality'])}`,
    costMoved('NEW')
  ),
  trigger(
    'usage_moved_away',
    'UPDATE ON usage_samples',
    `OLD.run_id IS NOT NULL AND ${differs(['run_id', 'stage_id'])}`,
    costMoved('OLD')
  )
].join('\n')

const changeRows = z.array(
  z.object({
    projectKey: z.string(),
    runId: z.string(),
    /** Null for a change to the run itself. */
    ordinal: z.number().nullable(),
    /** The length of the stage's longest list of checks, sessions or decisions. */
    items: z.number().nullable(),
    hasProgress: z.number().transform(Boolean)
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
                has_progress AS hasProgress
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
