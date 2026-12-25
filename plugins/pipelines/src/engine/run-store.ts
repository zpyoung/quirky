import type { ScopeLease } from '../contracts/workstreams-scope-v1'
import type { PipelineDefinition } from '../domain/pipeline-schema'
import { RunHistoryStore } from '../history/run-history'
import { RunEvidence } from '../replay/run-evidence'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'
import type { OneOffMetadata, PipelineRunRecord, StageStartRequest } from './run-state'
import { abandonUnconfirmedStart } from './unconfirmed-start'

/** Identifies an applied run even when its operation receipt could not be saved. */
export function pipelineRunId(projectKey: string, scopeId: string, operationId: string): string {
  return `run_${sha256Hex(`${projectKey}:${scopeId}:${operationId}`).slice(0, 16)}`
}

type RawRunRow = {
  project_key: string
  run_id: string
  scope_id: string
  pipeline_id: string
  pipeline_name: string
  definition_revision: number
  definition_digest: string
  definition_json: string
  one_off: number
  one_off_json: string | null
  status: 'running' | 'completed' | 'stopped'
  current_stage_id: string | null
  revision: number
  scope_epoch: number
  membership_revision: number
  lease_json: string | null
  state_json: string
  started_at: string
  updated_at: string
  finished_at: string | null
  archived_at: string | null
}

type PersistedStateBlob = Pick<
  PipelineRunRecord,
  | 'stages'
  | 'authorSessionIds'
  | 'authorFamiliesByMember'
  | 'handoffTask'
  | 'requirements'
  | 'orchestratorUnresponsiveSince'
  | 'rewakeSentAt'
>

function hydrateRunRow(row: RawRunRow): PipelineRunRecord {
  const blob = JSON.parse(row.state_json) as PersistedStateBlob
  for (const state of Object.values(blob.stages)) {
    // earlier versions kept too little here to repeat the start.
    if (typeof state.startingHandoff?.unanswered === 'object') {
      abandonUnconfirmedStart(state)
    }
  }
  return {
    projectKey: row.project_key,
    runId: row.run_id,
    scopeId: row.scope_id,
    pipelineId: row.pipeline_id,
    pipelineName: row.pipeline_name,
    definitionRevision: row.definition_revision,
    definitionDigest: row.definition_digest,
    definition: JSON.parse(row.definition_json) as PipelineDefinition,
    oneOff: row.one_off_json ? (JSON.parse(row.one_off_json) as OneOffMetadata) : null,
    status: row.status,
    currentStageId: row.current_stage_id,
    revision: row.revision,
    scopeEpoch: row.scope_epoch,
    membershipRevision: row.membership_revision,
    lease: row.lease_json ? (JSON.parse(row.lease_json) as ScopeLease) : null,
    stages: blob.stages,
    authorSessionIds: blob.authorSessionIds ?? [],
    authorFamiliesByMember: blob.authorFamiliesByMember ?? {},
    ...(blob.handoffTask ? { handoffTask: blob.handoffTask } : {}),
    ...(blob.requirements ? { requirements: blob.requirements } : {}),
    orchestratorUnresponsiveSince: blob.orchestratorUnresponsiveSince ?? null,
    rewakeSentAt: blob.rewakeSentAt ?? null,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
    archivedAt: row.archived_at
  }
}

export class PipelineRunStore {
  readonly history: RunHistoryStore
  readonly replay: RunEvidence

  constructor(private readonly store: PipelinesDb) {
    this.history = new RunHistoryStore(store)
    this.replay = new RunEvidence(store)
  }

  getRun(projectKey: string, runId: string): PipelineRunRecord | null {
    const row = this.store.db
      .prepare('SELECT * FROM runs WHERE project_key = ? AND run_id = ?')
      .get(projectKey, runId) as RawRunRow | undefined
    return row ? hydrateRunRow(row) : null
  }

  /** Recovers a committed apply, including a run whose receipt write failed. */
  getAppliedRun(projectKey: string, operationId: string): PipelineRunRecord | null {
    const receipt = this.getReceipt<{ runId: string }>(projectKey, operationId, 'engine.apply')
    if (receipt?.result) {
      const run = this.getRun(projectKey, receipt.result.runId)
      if (run) {
        return run
      }
    }
    const rows = this.store.db
      .prepare('SELECT run_id, scope_id FROM runs WHERE project_key = ?')
      .all(projectKey)
    const match = rows.find(
      (row) =>
        typeof row.scope_id === 'string' &&
        row.run_id === pipelineRunId(projectKey, row.scope_id, operationId)
    )
    return match && typeof match.run_id === 'string' ? this.getRun(projectKey, match.run_id) : null
  }

  getActiveRunByScope(projectKey: string, scopeId: string): PipelineRunRecord | null {
    const row = this.store.db
      .prepare(
        "SELECT * FROM runs WHERE project_key = ? AND scope_id = ? AND status = 'running' LIMIT 1"
      )
      .get(projectKey, scopeId) as RawRunRow | undefined
    return row ? hydrateRunRow(row) : null
  }

  getActiveOneOffByWorkspace(projectKey: string, workspaceId: string): PipelineRunRecord | null {
    return (
      this.listActiveOneOffs(projectKey).find((run) => run.oneOff?.workspaceId === workspaceId) ??
      null
    )
  }

  listActiveOneOffs(projectKey: string): PipelineRunRecord[] {
    const rows = this.store.db
      .prepare("SELECT * FROM runs WHERE project_key = ? AND one_off = 1 AND status = 'running'")
      .all(projectKey) as RawRunRow[]
    return rows.map(hydrateRunRow)
  }

  listRunningRunIds(projectKey: string): string[] {
    return this.store.db
      .prepare("SELECT run_id FROM runs WHERE project_key = ? AND status = 'running'")
      .all(projectKey)
      .flatMap((row) => (typeof row.run_id === 'string' ? [row.run_id] : []))
  }

  /** Lists terminal runs whose scope release has not been acknowledged. */
  listPendingFinalizations(projectKey: string): PipelineRunRecord[] {
    const rows = this.store.db
      .prepare(
        `SELECT r.run_id FROM runs r
         LEFT JOIN effect_receipts e ON e.project_key = r.project_key
           AND e.operation_id = r.run_id AND e.kind = 'engine.finalize'
         WHERE r.project_key = ? AND r.status <> 'running'
           AND (e.status IS NULL OR e.status = 'pending')
         ORDER BY COALESCE(e.updated_at, 0), r.started_at LIMIT 25`
      )
      .all(projectKey)
    return rows.flatMap((row) => {
      if (typeof row.run_id !== 'string') {
        return []
      }
      const run = this.getRun(projectKey, row.run_id)
      return run && run.status !== 'running' ? [run] : []
    })
  }

  /** Atomically writes run state, stage history projections, and resumable run event. */
  commitRun(
    run: PipelineRunRecord,
    expected?: number | 'absent',
    launch?: Parameters<RunEvidence['recordLaunch']>[1]
  ): PipelineRunRecord {
    return this.store.transaction(() => {
      if (expected !== undefined) {
        const current = this.store.db
          .prepare('SELECT revision FROM runs WHERE project_key = ? AND run_id = ?')
          .get(run.projectKey, run.runId) as { revision: number } | undefined
        if (expected === 'absent' ? current : current?.revision !== expected) {
          throw new Error('stale_run_revision')
        }
      }
      this.dropAnsweredStarts(run)
      const blob: PersistedStateBlob = {
        stages: run.stages,
        authorSessionIds: run.authorSessionIds,
        authorFamiliesByMember: run.authorFamiliesByMember,
        handoffTask: run.handoffTask,
        requirements: run.requirements,
        orchestratorUnresponsiveSince: run.orchestratorUnresponsiveSince,
        rewakeSentAt: run.rewakeSentAt
      }
      this.store.db
        .prepare(
          `INSERT INTO runs(
             project_key, run_id, scope_id, pipeline_id, pipeline_name,
             definition_revision, definition_digest, definition_json,
             one_off, one_off_json, status, current_stage_id, revision,
             scope_epoch, membership_revision, lease_json, state_json,
             started_at, updated_at, finished_at, archived_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_key, run_id) DO UPDATE SET
             status = excluded.status,
             current_stage_id = excluded.current_stage_id,
             revision = excluded.revision,
             scope_epoch = excluded.scope_epoch,
             membership_revision = excluded.membership_revision,
             lease_json = excluded.lease_json,
             state_json = excluded.state_json,
             one_off_json = excluded.one_off_json,
             updated_at = excluded.updated_at,
             finished_at = excluded.finished_at,
             archived_at = excluded.archived_at`
        )
        .run(
          run.projectKey,
          run.runId,
          run.scopeId,
          run.pipelineId,
          run.pipelineName,
          run.definitionRevision,
          run.definitionDigest,
          JSON.stringify(run.definition),
          run.oneOff ? 1 : 0,
          run.oneOff ? JSON.stringify(run.oneOff) : null,
          run.status,
          run.currentStageId,
          run.revision,
          run.scopeEpoch,
          run.membershipRevision,
          run.lease ? JSON.stringify(run.lease) : null,
          JSON.stringify(blob),
          run.startedAt,
          run.updatedAt,
          run.finishedAt,
          run.archivedAt
        )

      for (const [ordinal, stage] of run.definition.stages.entries()) {
        const s = run.stages[stage.id]
        if (!s) {
          continue
        }
        this.history.upsertStageHistory(run.projectKey, run.runId, {
          stageId: stage.id,
          ordinal,
          name: stage.name,
          status: s.status,
          attempts: s.attempts,
          round: s.round,
          openedAt: s.openedAt,
          finishedAt: s.finishedAt,
          gates: s.gateResults.map((g) => `${g.check}:${g.outcome}`),
          checks: s.gateResults.map((g) => ({
            memberKey: g.memberKey,
            outcome: g.outcome,
            attempt: g.attempt,
            round: g.round,
            at: g.at,
            diagnostic: g.diagnostic,
            reason: g.reason,
            command: g.command,
            cwd: g.cwd ?? null
          })),
          sessions: s.sessions.map((sess) => ({
            sessionId: sess.sessionId,
            memberKey: sess.memberKey,
            role: sess.role,
            attempt: sess.attempt,
            round: sess.round,
            agent: sess.agent,
            model: sess.model,
            startedAt: sess.startedAt,
            endedAt: sess.endedAt,
            outcome: sess.outcome
          })),
          decisions: s.decisions.map((d) => ({
            id: d.decisionId,
            kind: d.kind,
            state: d.state,
            by: d.by,
            at: d.at,
            round: d.round,
            optionId: d.optionId
          }))
        })
      }
      if (launch) {
        this.replay.recordLaunch(run, launch)
      }
      this.replay.recordProgress(run)
      if (
        run.status !== 'running' &&
        !this.getReceipt(run.projectKey, run.runId, 'engine.finalize')
      ) {
        this.saveReceipt(
          run.projectKey,
          run.runId,
          'engine.finalize',
          'pending',
          {},
          null,
          Date.now()
        )
      }
      this.history.appendRunEvent(
        run.projectKey,
        run.runId,
        run.revision,
        run.status,
        run.updatedAt
      )
      return run
    })
  }

  /** What an unconfirmed start asked for. The host refuses the same start with anything else in it. */
  getStartRequest(projectKey: string, startId: string): StageStartRequest | null {
    return this.getReceipt<StageStartRequest>(projectKey, startId, 'stage.start')?.result ?? null
  }

  saveStartRequest(projectKey: string, startId: string, request: StageStartRequest): void {
    this.saveReceipt(projectKey, startId, 'stage.start', 'pending', {}, request, Date.now())
  }

  /** Its text can hold resources that nothing else keeps, so it goes as soon as it can't be repeated. */
  private dropAnsweredStarts(run: PipelineRunRecord): void {
    for (const [stageId, { startingHandoff }] of Object.entries(run.stages)) {
      if (!startingHandoff) {
        continue
      }
      if (run.status !== 'running' || stageId !== run.currentStageId) {
        delete startingHandoff.unanswered
      }
      if (!startingHandoff.unanswered) {
        this.store.db
          .prepare(
            "DELETE FROM effect_receipts WHERE project_key = ? AND operation_id = ? AND kind = 'stage.start'"
          )
          .run(run.projectKey, startingHandoff.id)
      }
    }
  }

  getReceipt<T>(
    projectKey: string,
    operationId: string,
    kind: string
  ): { status: string; result: T | null } | null {
    const row = this.store.db
      .prepare(
        'SELECT status, result_json FROM effect_receipts WHERE project_key = ? AND operation_id = ? AND kind = ?'
      )
      .get(projectKey, operationId, kind) as
      | { status: string; result_json: string | null }
      | undefined
    if (!row) {
      return null
    }
    return {
      status: row.status,
      result: row.result_json ? (JSON.parse(row.result_json) as T) : null
    }
  }

  saveReceipt(
    projectKey: string,
    operationId: string,
    kind: string,
    status: string,
    payload: unknown,
    result: unknown,
    nowMs: number
  ): void {
    this.store.db
      .prepare(
        `INSERT INTO effect_receipts(project_key, operation_id, kind, status, payload_json, result_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key, operation_id, kind) DO UPDATE SET
           status = excluded.status,
           result_json = excluded.result_json,
           updated_at = excluded.updated_at`
      )
      .run(
        projectKey,
        operationId,
        kind,
        status,
        JSON.stringify(payload),
        result === undefined ? null : JSON.stringify(result),
        nowMs,
        nowMs
      )
  }
}
