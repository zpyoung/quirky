import type {
  ExportedRunSummary,
  ExportedStageDetail,
  RunsGetResult
} from '../contracts/pipelines-exports-v1'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'
import { redactDiagnostic, rollupUsageCosts, type StageSessionUse } from './usage-cost-rollup'
import { UsageSampleStore, type RunCosts } from './usage-sample-store'

/** Checks, sessions and decisions in one page of a stage. */
export const STAGE_PAGE_SIZE = 50

type RunRow = {
  project_key: string
  run_id: string
  scope_id: string
  pipeline_id: string
  pipeline_name: string
  definition_revision: number
  definition_digest: string
  one_off: number
  status: 'running' | 'completed' | 'stopped'
  current_stage_id: string | null
  revision: number
  started_at: string
  updated_at: string
  finished_at: string | null
  archived_at: string | null
}

type StageHistoryRow = {
  stage_id: string
  ordinal: number
  name: string
  status: string
  attempts: number
  round: number
  opened_at: string | null
  finished_at: string | null
  gates_json: string
  checks_json: string
  sessions_json: string
  decisions_json: string
}

type StageSessionRecord = {
  sessionId: string
  memberKey: string | null
  role: 'work' | 'fix' | 'check'
  attempt: number | null
  round: number | null
  agent: string
  model: string | null
  startedAt: string
  endedAt: string | null
  outcome: string
}

type StageCheckRecord = {
  memberKey: string
  outcome: 'verified' | 'failed' | 'skipped' | 'waived' | 'unavailable' | 'check-error'
  attempt: number
  round: number
  at: string
  diagnostic: string
  /** Absent on runs recorded before the panel showed them. */
  reason?: string
  command?: string | null
  cwd?: string | null
}

type StageDecisionRecord = {
  id: string
  kind: string
  state: string
  by: string | null
  at: string
  round: number | null
  optionId: string | null
}

/** What the panel and tools read; `runs.get` v1 is strict, so it drops the newer check fields. */
export type RunStageDetail = Omit<ExportedStageDetail, 'checks'> & { checks: StageCheckRecord[] }
export type RunDetail = { run: ExportedRunSummary; stages: RunStageDetail[]; cursor: null }

export function exportRunDetailV1(detail: RunDetail): RunsGetResult {
  return {
    ...detail,
    stages: detail.stages.map((stage) => ({
      ...stage,
      checks: exportStageChecksV1(stage.checks)
    }))
  }
}

export function exportStageChecksV1(
  checks: readonly StageCheckRecord[]
): ExportedStageDetail['checks'] {
  return checks.map(({ memberKey, outcome, attempt, round, at, diagnostic }) => ({
    memberKey,
    outcome,
    attempt,
    round,
    at,
    diagnostic
  }))
}

export class RunHistoryStore {
  readonly usage: UsageSampleStore

  constructor(private readonly store: PipelinesDb) {
    this.usage = new UsageSampleStore(store)
  }

  /** Records a stage snapshot and emits a resumable run change event atomically. */
  upsertStageHistory(
    projectKey: string,
    runId: string,
    stage: {
      stageId: string
      ordinal: number
      name: string
      status: string
      attempts: number
      round: number
      openedAt: string | null
      finishedAt: string | null
      gates: string[]
      checks: StageCheckRecord[]
      sessions: StageSessionRecord[]
      decisions: StageDecisionRecord[]
    }
  ): void {
    const redactedChecks = stage.checks.map((c) => ({
      ...c,
      diagnostic: redactDiagnostic(c.diagnostic),
      ...(c.command ? { command: redactDiagnostic(c.command) } : {})
    }))
    this.store.db
      .prepare(
        `INSERT INTO run_history_stages(
           project_key, run_id, stage_id, ordinal, name, status, attempts, round,
           opened_at, finished_at, gates_json, checks_json, sessions_json, decisions_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key, run_id, stage_id) DO UPDATE SET
           ordinal = excluded.ordinal,
           name = excluded.name,
           status = excluded.status,
           attempts = excluded.attempts,
           round = excluded.round,
           opened_at = excluded.opened_at,
           finished_at = excluded.finished_at,
           gates_json = excluded.gates_json,
           checks_json = excluded.checks_json,
           sessions_json = excluded.sessions_json,
           decisions_json = excluded.decisions_json`
      )
      .run(
        projectKey,
        runId,
        stage.stageId,
        stage.ordinal,
        stage.name,
        stage.status,
        stage.attempts,
        stage.round,
        stage.openedAt,
        stage.finishedAt,
        JSON.stringify(stage.gates),
        JSON.stringify(redactedChecks),
        JSON.stringify(stage.sessions),
        JSON.stringify(stage.decisions)
      )
  }

  appendRunEvent(
    projectKey: string,
    runId: string,
    revision: number,
    status: 'running' | 'completed' | 'stopped',
    at: string
  ): string {
    const eventId = `re_${sha256Hex(`${projectKey}:${runId}:${revision}:${status}:${at}`).slice(0, 20)}`
    this.store.db
      .prepare(
        `INSERT OR IGNORE INTO run_events(project_key, event_id, run_id, revision, status, at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(projectKey, eventId, runId, revision, status, at)
    return eventId
  }

  listRuns(
    projectKey: string,
    query?: {
      status?: 'running' | 'completed' | 'stopped'
      scopeId?: string
      /** One-off runs started in this workspace. The row has no workspace column; the metadata does. */
      workspaceId?: string
      oneOffOnly?: boolean
      cursor?: string
      limit?: number
    }
  ): { runs: ExportedRunSummary[]; cursor: string | null; coverage: 'complete' | 'partial' } {
    const limit = Math.min(100, Math.max(1, query?.limit ?? 50))
    const conditions = ['project_key = ?']
    const values: (string | number)[] = [projectKey]
    if (query?.status) {
      conditions.push('status = ?')
      values.push(query.status)
    }
    if (query?.scopeId) {
      conditions.push('scope_id = ?')
      values.push(query.scopeId)
    }
    if (query?.workspaceId) {
      conditions.push('one_off = 1', "json_extract(one_off_json, '$.workspaceId') = ?")
      values.push(query.workspaceId)
    } else if (query?.oneOffOnly) {
      conditions.push('one_off = 1')
    }
    const rows = this.store.db
      .prepare(
        `SELECT project_key, run_id, scope_id, pipeline_id, pipeline_name,
                definition_revision, definition_digest, one_off, status,
                current_stage_id, revision, started_at, updated_at, finished_at, archived_at
         FROM runs
         WHERE ${conditions.join(' AND ')}
         ORDER BY updated_at DESC, run_id DESC`
      )
      .all(...values) as RunRow[]

    const offset =
      query?.cursor === undefined ? 0 : rows.findIndex((r) => r.run_id === query.cursor) + 1
    const slice = rows.slice(offset, offset + limit)
    const costs = this.usage.runCosts(
      projectKey,
      slice.map((row) => row.run_id)
    )
    const runs = slice.map((row) => this.projectSummary(row, costs))
    const nextCursor = offset + slice.length < rows.length ? (slice.at(-1)?.run_id ?? null) : null
    const coverage = runs.some((r) => r.coverage === 'partial') ? 'partial' : 'complete'
    return { runs, cursor: nextCursor, coverage }
  }

  /**
   * A stage shows its `newest` checks, sessions and decisions, or one `page` of them. Pages count
   * from zero, oldest first.
   */
  getRunDetail(
    projectKey: string,
    runId: string,
    { page, newest = STAGE_PAGE_SIZE }: { page?: number; newest?: number } = {}
  ): RunDetail | null {
    const row = this.store.db
      .prepare(
        `SELECT project_key, run_id, scope_id, pipeline_id, pipeline_name,
                definition_revision, definition_digest, one_off, status,
                current_stage_id, revision, started_at, updated_at, finished_at, archived_at
         FROM runs WHERE project_key = ? AND run_id = ?`
      )
      .get(projectKey, runId) as RunRow | undefined
    if (!row) {
      return null
    }
    const costs = this.usage.runCosts(projectKey, [runId])
    const costOf = (matches: (use: Omit<StageSessionUse, 'startedMs'>) => boolean) =>
      rollupUsageCosts(costs.costs.filter(matches), costs.uses.filter(matches))

    const stageRows = this.store.db
      .prepare(
        `SELECT stage_id, ordinal, name, status, attempts, round, opened_at, finished_at,
                gates_json, checks_json, sessions_json, decisions_json
         FROM run_history_stages
         WHERE project_key = ? AND run_id = ?
         ORDER BY ordinal ASC`
      )
      .all(projectKey, runId) as StageHistoryRow[]

    const gatePage = page ?? 0
    const pageOf = <T>(items: T[]) =>
      page === undefined
        ? items.slice(-newest)
        : items.slice(page * STAGE_PAGE_SIZE, (page + 1) * STAGE_PAGE_SIZE)
    const stages: RunStageDetail[] = stageRows.map((s) => {
      const sessions = (JSON.parse(s.sessions_json) as StageSessionRecord[]).map((sess) => ({
        ...sess,
        cost: costOf(
          (use) =>
            use.runId === runId && use.stageId === s.stage_id && use.sessionId === sess.sessionId
        )
      }))
      const gates: string[] = JSON.parse(s.gates_json)
      const checks: StageCheckRecord[] = JSON.parse(s.checks_json)
      const decisions: StageDecisionRecord[] = JSON.parse(s.decisions_json)
      return {
        stageId: s.stage_id,
        name: s.name,
        status: s.status,
        attempts: s.attempts,
        round: s.round,
        openedAt: s.opened_at,
        finishedAt: s.finished_at,
        cost: costOf((use) => use.runId === runId && use.stageId === s.stage_id),
        gates: gates.slice(gatePage * 100, (gatePage + 1) * 100),
        moreGates: gates.length > (gatePage + 1) * 100,
        checks: pageOf(checks),
        sessions: pageOf(sessions),
        decisions: pageOf(decisions)
      }
    })

    return {
      run: this.projectSummary(row, costs),
      stages,
      cursor: null
    }
  }

  listRunChanges(
    projectKey: string,
    query?: { cursor?: string; limit?: number }
  ): {
    events: {
      eventId: string
      cursor: string
      runId: string
      revision: number
      status: 'running' | 'completed' | 'stopped'
      at: string
    }[]
    cursor: string | null
  } {
    const limit = Math.min(100, Math.max(1, query?.limit ?? 50))
    let afterSeq = 0
    if (query?.cursor) {
      const found = this.store.db
        .prepare('SELECT seq FROM run_events WHERE project_key = ? AND event_id = ?')
        .get(projectKey, query.cursor) as { seq: number } | undefined
      if (!found) {
        throw new Error('cursor_expired')
      }
      afterSeq = found.seq
    }
    const rows = this.store.db
      .prepare(
        `SELECT seq, event_id, run_id, revision, status, at
         FROM run_events
         WHERE project_key = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(projectKey, afterSeq, limit + 1) as {
      seq: number
      event_id: string
      run_id: string
      revision: number
      status: 'running' | 'completed' | 'stopped'
      at: string
    }[]
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    return {
      events: page.map((r) => ({
        eventId: r.event_id,
        cursor: r.event_id,
        runId: r.run_id,
        revision: r.revision,
        status: r.status,
        at: r.at
      })),
      cursor: hasMore ? (page.at(-1)?.event_id ?? null) : null
    }
  }

  private projectSummary(row: RunRow, { costs, uses }: RunCosts): ExportedRunSummary {
    const cost = rollupUsageCosts(
      costs.filter((item) => item.runId === row.run_id),
      uses.filter((item) => item.runId === row.run_id)
    )
    return {
      runId: row.run_id,
      scopeId: row.scope_id,
      pipelineId: row.pipeline_id,
      pipelineName: row.pipeline_name,
      oneOff: row.one_off === 1,
      status: row.status,
      currentStageId: row.current_stage_id,
      definition: {
        kind: 'snapshot',
        id: row.pipeline_id,
        revision: row.definition_revision,
        digest: row.definition_digest
      },
      revision: row.revision,
      startedAt: row.started_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
      archivedAt: row.archived_at,
      coverage: cost.quality === 'partial' ? 'partial' : 'complete',
      cost
    }
  }
}
