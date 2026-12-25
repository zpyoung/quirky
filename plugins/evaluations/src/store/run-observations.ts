import { z } from 'zod'
import {
  stageSchema,
  type ProviderDetail,
  type ProviderEvent,
  type ProviderProblem,
  type ProviderRun,
  type ProviderStage
} from '../pipeline-run-client'
import { OUTCOME_TABLES } from '../outcomes/outcome-ledger'
import { deleteWorkEvidence } from '../work-evidence/work-evidence-store'
import type { EvaluationsDb } from './evaluations-db'

const flag = z.number().transform((value) => value === 1)

const observationRow = z.object({
  observing: flag,
  event_cursor: z.string().nullable(),
  list_cursor: z.string().nullable(),
  list_pending: flag,
  listed_at: z.number().nullable(),
  provider_state: z.enum([
    'unchecked',
    'ok',
    'not_enabled',
    'incompatible',
    'access_denied',
    'unexpected_response',
    'unreachable'
  ]),
  checked_at: z.number().nullable(),
  synced_at: z.number().nullable()
})

const runRow = z
  .object({
    run_id: z.string(),
    revision: z.number(),
    scope_id: z.string(),
    pipeline_id: z.string(),
    pipeline_name: z.string(),
    one_off: flag,
    status: z.enum(['running', 'completed', 'stopped']),
    current_stage_id: z.string().nullable(),
    definition_kind: z.string(),
    definition_id: z.string(),
    definition_revision: z.number(),
    definition_digest: z.string(),
    started_at: z.string(),
    started_ms: z.number().nullable(),
    updated_at: z.string(),
    finished_at: z.string().nullable(),
    finished_ms: z.number().nullable(),
    archived_at: z.string().nullable(),
    coverage: z.enum(['complete', 'partial']),
    cost_currency: z.string().nullable(),
    cost_micros: z.string().nullable(),
    cost_quality: z.enum(['reported', 'estimated', 'partial', 'unavailable']),
    purpose: z.string().nullable(),
    parent_run_id: z.string().nullable(),
    parent_stage_id: z.string().nullable(),
    parent_attempt: z.number().nullable(),
    detail_state: z.enum(['pending', 'loaded', 'missing', 'too_large']),
    detail_revision: z.number().nullable(),
    detail_truncated: flag,
    interventions: z.number().nullable()
  })
  .transform((row) => ({
    runId: row.run_id,
    revision: row.revision,
    scopeId: row.scope_id,
    pipelineId: row.pipeline_id,
    pipelineName: row.pipeline_name,
    oneOff: row.one_off,
    status: row.status,
    currentStageId: row.current_stage_id,
    definition: {
      kind: row.definition_kind,
      id: row.definition_id,
      revision: row.definition_revision,
      digest: row.definition_digest
    },
    startedAt: row.started_at,
    startedMs: row.started_ms,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
    finishedMs: row.finished_ms,
    archivedAt: row.archived_at,
    coverage: row.coverage,
    cost: { currency: row.cost_currency, micros: row.cost_micros, quality: row.cost_quality },
    purpose: row.purpose,
    parentRunId: row.parent_run_id,
    parentAttempt:
      row.parent_stage_id === null || row.parent_attempt === null
        ? null
        : { stageId: row.parent_stage_id, attempt: row.parent_attempt },
    detailState: row.detail_state,
    detailRevision: row.detail_revision,
    detailTruncated: row.detail_truncated,
    interventions: row.interventions
  }))

const queueRow = z.object({ run_id: z.string(), wanted_revision: z.number() })
const countRow = z.object({ count: z.number() })
const stageRow = z.object({ stage_json: z.string() })

export type ObservedRun = z.infer<typeof runRow>
export type Observation = z.infer<typeof observationRow>

// Version 1 returns at most this many of each and does not say when it dropped the rest.
const STAGE_RECORD_LIMIT = 50
const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 3_600_000

function milliseconds(value: string | null): number | null {
  const parsed = value === null ? Number.NaN : Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

export function stageMayBeTruncated(stage: ProviderStage): boolean {
  return (
    stage.moreGates ||
    (!stage.allRecords &&
      [stage.checks, stage.sessions, stage.decisions].some(
        (records) => records.length >= STAGE_RECORD_LIMIT
      ))
  )
}

/** v1 names who settled a decision but not whether that was a person or a coordinator agent. */
export function countInterventions(stages: readonly ProviderStage[]): number {
  return stages
    .flatMap((stage) => stage.decisions)
    .filter((decision) => decision.state === 'settled' && decision.by !== 'system').length
}

export class ObservationPaused extends Error {}

export class RunObservations {
  constructor(private readonly store: EvaluationsDb) {}

  observation(projectKey: string): Observation {
    const read = () =>
      this.store.db
        .prepare('SELECT * FROM project_observation WHERE project_key = ?')
        .get(projectKey)
    let row = read()
    if (!row) {
      this.store.db
        .prepare('INSERT OR IGNORE INTO project_observation(project_key) VALUES (?)')
        .run(projectKey)
      row = read()
    }
    return observationRow.parse(row)
  }

  setObserving(projectKey: string, observing: boolean): void {
    this.store.db
      .prepare(
        `INSERT INTO project_observation(project_key, observing) VALUES (?, ?)
         ON CONFLICT(project_key) DO UPDATE SET observing = excluded.observing`
      )
      .run(projectKey, observing ? 1 : 0)
  }

  /** Leaves observation paused, so the next sync cannot quietly read everything back. */
  deleteProject(projectKey: string): void {
    this.store.transaction(() => {
      for (const table of [
        'observed_runs',
        'observed_events',
        'observed_stages',
        'detail_queue',
        'project_observation',
        ...OUTCOME_TABLES
      ]) {
        this.store.db.prepare(`DELETE FROM ${table} WHERE project_key = ?`).run(projectKey)
      }
      deleteWorkEvidence(this.store, projectKey)
      this.store.db
        .prepare('INSERT INTO project_observation(project_key, observing) VALUES (?, 0)')
        .run(projectKey)
    })
  }

  recordCheck(
    projectKey: string,
    check: { state: 'ok' | ProviderProblem; at: number; complete: boolean }
  ): void {
    this.store.db
      .prepare(
        `UPDATE project_observation
         SET provider_state = ?, checked_at = ?, synced_at = CASE WHEN ? THEN ? ELSE synced_at END
         WHERE project_key = ?`
      )
      .run(check.state, check.at, check.complete ? 1 : 0, check.at, projectKey)
  }

  /** The position moves in the same transaction as its events, so a crash repeats a page and never skips one. */
  commitEvents(projectKey: string, events: readonly ProviderEvent[]): void {
    const position = events.at(-1)?.cursor
    if (position === undefined) {
      return
    }
    this.commit(projectKey, () => {
      const insert = this.store.db.prepare(
        `INSERT OR IGNORE INTO observed_events(project_key, event_id, run_id, revision, status, at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      for (const event of events) {
        const added = insert.run(
          projectKey,
          event.eventId,
          event.runId,
          event.revision,
          event.status,
          event.at
        )
        const known = this.run(projectKey, event.runId)
        if (added.changes > 0 && (known?.detailRevision ?? 0) < event.revision) {
          this.queueDetail(projectKey, event.runId, event.revision)
        }
      }
      this.store.db
        .prepare('UPDATE project_observation SET event_cursor = ? WHERE project_key = ?')
        .run(position, projectKey)
    })
  }

  /** Forgets both positions but no runs. The next sync reads the feed and the list from the start. */
  restartObservation(projectKey: string): void {
    this.store.transaction(() => {
      this.store.db
        .prepare(
          `UPDATE project_observation
           SET event_cursor = NULL, list_cursor = NULL, list_pending = 1 WHERE project_key = ?`
        )
        .run(projectKey)
    })
  }

  /** Makes the next sync compare every listed run again, not only the most recent page. */
  requestFullList(projectKey: string): void {
    this.store.db
      .prepare(
        `UPDATE project_observation SET list_cursor = NULL, list_pending = 1
         WHERE project_key = ? AND list_pending = 0`
      )
      .run(projectKey)
  }

  commitRuns(
    projectKey: string,
    runs: readonly ProviderRun[],
    listing?: { next: string | null; at: number }
  ): void {
    this.commit(projectKey, () => {
      for (const run of runs) {
        const known = this.run(projectKey, run.runId)
        if (known && run.revision < known.revision) {
          continue
        }
        this.writeRun(projectKey, run)
        const newRevision = !known || run.revision > known.revision
        const costChanged =
          known?.cost.micros !== run.cost.micros ||
          known.cost.currency !== run.cost.currency ||
          known.cost.quality !== run.cost.quality
        if (newRevision || costChanged) {
          this.queueDetail(projectKey, run.runId, run.revision)
        }
        if (newRevision) {
          this.store.db
            .prepare(
              `UPDATE observed_runs SET detail_state = 'pending' WHERE project_key = ? AND run_id = ?`
            )
            .run(projectKey, run.runId)
        }
      }
      if (listing) {
        this.store.db
          .prepare(
            `UPDATE project_observation
             SET list_cursor = ?, list_pending = ?, listed_at = CASE WHEN ? THEN listed_at ELSE ? END
             WHERE project_key = ?`
          )
          .run(
            listing.next,
            listing.next === null ? 0 : 1,
            listing.next === null ? 0 : 1,
            listing.at,
            projectKey
          )
      }
    })
  }

  dueDetails(projectKey: string, now: number, limit: number): { runId: string }[] {
    return this.store.db
      .prepare(
        `SELECT queue.run_id, queue.wanted_revision FROM detail_queue AS queue
         LEFT JOIN observed_runs AS runs
           ON runs.project_key = queue.project_key AND runs.run_id = queue.run_id
         WHERE queue.project_key = ? AND queue.due_at <= ?
         ORDER BY runs.started_ms IS NULL DESC, runs.started_ms DESC, queue.run_id LIMIT ?`
      )
      .all(projectKey, now, limit)
      .map((row) => ({ runId: queueRow.parse(row).run_id }))
  }

  commitDetail(projectKey: string, detail: ProviderDetail, now: number): void {
    const { run, stages } = detail
    this.commit(projectKey, () => {
      const before = this.run(projectKey, run.runId)
      if (!before || run.revision >= before.revision) {
        this.writeRun(projectKey, run)
      }
      if ((before?.detailRevision ?? 0) <= run.revision) {
        this.store.db
          .prepare('DELETE FROM observed_stages WHERE project_key = ? AND run_id = ?')
          .run(projectKey, run.runId)
        const insert = this.store.db.prepare(
          `INSERT INTO observed_stages(project_key, run_id, ordinal, stage_id, stage_json)
           VALUES (?, ?, ?, ?, ?)`
        )
        for (const [ordinal, stage] of stages.entries()) {
          insert.run(projectKey, run.runId, ordinal, stage.stageId, JSON.stringify(stage))
        }
        this.store.db
          .prepare(
            `UPDATE observed_runs
             SET detail_state = CASE WHEN revision > ? THEN 'pending' ELSE 'loaded' END,
                 detail_revision = ?, detail_truncated = ?, interventions = ?
             WHERE project_key = ? AND run_id = ?`
          )
          .run(
            run.revision,
            run.revision,
            detail.truncated || stages.some(stageMayBeTruncated) ? 1 : 0,
            countInterventions(stages),
            projectKey,
            run.runId
          )
      }
      this.store.db
        .prepare(
          'DELETE FROM detail_queue WHERE project_key = ? AND run_id = ? AND wanted_revision <= ?'
        )
        .run(projectKey, run.runId, run.revision)
      this.delayDetail(projectKey, run.runId, now)
    })
  }

  failDetail(
    projectKey: string,
    runId: string,
    reason: 'missing' | 'too_large' | 'changing' | 'unreadable',
    now: number
  ): void {
    this.commit(projectKey, () => {
      if (reason === 'changing' || reason === 'unreadable') {
        this.delayDetail(projectKey, runId, now)
        return
      }
      this.store.db
        .prepare('UPDATE observed_runs SET detail_state = ? WHERE project_key = ? AND run_id = ?')
        .run(reason, projectKey, runId)
      this.store.db
        .prepare('DELETE FROM detail_queue WHERE project_key = ? AND run_id = ?')
        .run(projectKey, runId)
    })
  }

  runs(projectKey: string): ObservedRun[] {
    return this.store.db
      .prepare(
        `SELECT * FROM observed_runs WHERE project_key = ?
         ORDER BY started_ms IS NULL, started_ms DESC, run_id`
      )
      .all(projectKey)
      .map((row) => runRow.parse(row))
  }

  run(projectKey: string, runId: string): ObservedRun | null {
    const row = this.store.db
      .prepare('SELECT * FROM observed_runs WHERE project_key = ? AND run_id = ?')
      .get(projectKey, runId)
    return row ? runRow.parse(row) : null
  }

  stages(projectKey: string, runId: string): ProviderStage[] {
    return this.store.db
      .prepare(
        'SELECT stage_json FROM observed_stages WHERE project_key = ? AND run_id = ? ORDER BY ordinal'
      )
      .all(projectKey, runId)
      .map((row) => stageSchema.parse(JSON.parse(stageRow.parse(row).stage_json)))
  }

  /** Runs the change feed announced that Pipelines has not returned. */
  unresolvedRuns(projectKey: string): number {
    return countRow.parse(
      this.store.db
        .prepare(
          `SELECT COUNT(DISTINCT run_id) AS count FROM observed_events AS events
           WHERE project_key = ? AND NOT EXISTS (
             SELECT 1 FROM observed_runs AS runs
             WHERE runs.project_key = events.project_key AND runs.run_id = events.run_id
           )`
        )
        .get(projectKey)
    ).count
  }

  /** Pausing or deleting a project must also stop a sync that is waiting for Pipelines. */
  private commit(projectKey: string, work: () => void): void {
    this.store.transaction(() => {
      if (!this.observation(projectKey).observing) {
        throw new ObservationPaused('observation_paused')
      }
      work()
    })
  }

  private queueDetail(projectKey: string, runId: string, revision: number): void {
    this.store.db
      .prepare(
        `INSERT INTO detail_queue(project_key, run_id, wanted_revision) VALUES (?, ?, ?)
         ON CONFLICT(project_key, run_id) DO UPDATE SET
           wanted_revision = MAX(wanted_revision, excluded.wanted_revision),
           failures = 0, due_at = 0`
      )
      .run(projectKey, runId, revision)
  }

  private delayDetail(projectKey: string, runId: string, now: number): void {
    this.store.db
      .prepare(
        `UPDATE detail_queue
         SET failures = MIN(failures + 1, 10),
             due_at = ? + MIN(?, ? * (1 << failures))
         WHERE project_key = ? AND run_id = ?`
      )
      .run(now, RETRY_MAX_MS, RETRY_BASE_MS, projectKey, runId)
  }

  private writeRun(projectKey: string, run: ProviderRun): void {
    this.store.db
      .prepare(
        `INSERT INTO observed_runs(
           project_key, run_id, revision, scope_id, pipeline_id, pipeline_name, one_off, status,
           current_stage_id, definition_kind, definition_id, definition_revision, definition_digest,
           started_at, started_ms, updated_at, finished_at, finished_ms, archived_at, coverage,
           cost_currency, cost_micros, cost_quality,
           purpose, parent_run_id, parent_stage_id, parent_attempt
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key, run_id) DO UPDATE SET
           revision = excluded.revision, scope_id = excluded.scope_id,
           pipeline_id = excluded.pipeline_id, pipeline_name = excluded.pipeline_name,
           one_off = excluded.one_off, status = excluded.status,
           current_stage_id = excluded.current_stage_id,
           definition_kind = excluded.definition_kind, definition_id = excluded.definition_id,
           definition_revision = excluded.definition_revision,
           definition_digest = excluded.definition_digest,
           started_at = excluded.started_at, started_ms = excluded.started_ms,
           updated_at = excluded.updated_at,
           finished_at = excluded.finished_at, finished_ms = excluded.finished_ms,
           archived_at = excluded.archived_at, coverage = excluded.coverage,
           cost_currency = excluded.cost_currency, cost_micros = excluded.cost_micros,
           cost_quality = excluded.cost_quality,
           purpose = COALESCE(excluded.purpose, purpose),
           parent_run_id = COALESCE(excluded.parent_run_id, parent_run_id),
           parent_stage_id = COALESCE(excluded.parent_stage_id, parent_stage_id),
           parent_attempt = COALESCE(excluded.parent_attempt, parent_attempt)`
      )
      .run(
        projectKey,
        run.runId,
        run.revision,
        run.scopeId,
        run.pipelineId,
        run.pipelineName,
        run.oneOff ? 1 : 0,
        run.status,
        run.currentStageId,
        run.definition.kind,
        run.definition.id,
        run.definition.revision,
        run.definition.digest,
        run.startedAt,
        milliseconds(run.startedAt),
        run.updatedAt,
        run.finishedAt,
        milliseconds(run.finishedAt),
        run.archivedAt,
        run.coverage,
        run.cost.currency,
        run.cost.micros,
        run.cost.quality,
        run.purpose ?? null,
        run.parentRunId ?? null,
        run.parentAttempt?.stageId ?? null,
        run.parentAttempt?.attempt ?? null
      )
  }
}
