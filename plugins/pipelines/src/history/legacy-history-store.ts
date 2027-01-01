import { z } from 'zod'
import {
  LEGACY_DETAIL_STAGES_DEFAULT,
  LEGACY_DETAIL_STAGES_MAX,
  LEGACY_PAGE_DEFAULT,
  LEGACY_PAGE_MAX,
  legacyLedgerSchema,
  type LegacyCost,
  type LegacyRun,
  type LegacySession
} from './legacy-history-schema'
import {
  legacyStreamKey,
  planLegacyImport,
  type LegacyExistingStream,
  type LegacyImportSummary
} from './legacy-history-import'
import { displayId, legacyDigest, sanitizeToken } from './legacy-history-redact'
import { aggregateLegacyCost, legacySessionCosts } from './legacy-history-cost'

/**
 * Persistence for imported legacy history, in its own table on the plugin
 * database. Native run tables are never read or written here, so an imported
 * run can never be resumed, stopped, or mixed into live Run History.
 * Compatible with PipelinesDb's DatabaseSync (`new LegacyHistoryStore(db.db)`).
 */

export type LegacyHistoryStatement = {
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): unknown
}
export type LegacyHistoryDbLike = {
  exec(sql: string): unknown
  prepare(sql: string): LegacyHistoryStatement
}

export type LegacyRunSummary = {
  source: 'legacy-import'
  runKey: string
  ownerHostId: string
  workstreamId: string
  runId: string
  status: LegacyRun['status']
  startedAt: string
  updatedAt: string
  finishedAt: string | null
  archivedAt: string | null
  coverage: LegacyRun['coverage']
  revision: number
  definitionId: string
  stageCount: number
  cost: LegacyCost
  importedAt: string
  sourceDigest: string
  sequence: number
}
export type LegacyRunsPage = {
  runs: LegacyRunSummary[]
  nextCursor: string | null
  degraded: boolean
  digest: string
}

export type LegacyStageView = {
  stageId: string
  status: string
  attempts: number
  round: number
  openedAt: string | null
  finishedAt: string | null
  cost: LegacyCost
  sessions: {
    attempt: number | null
    sessionId: string
    memberId: string | null
    role: LegacyRun['stages'][number]['sessions'][number]['role']
    round: number | null
    agent: string
    model: string | null
    startedAt: string
    endedAt: string | null
    outcome: string
    cost: LegacyCost
  }[]
  decisions: LegacyRun['stages'][number]['decisions']
  checks: LegacyRun['stages'][number]['checks']
}
export type LegacyRunDetail = {
  source: 'legacy-import'
  readOnly: true
  canResume: false
  stream: {
    ownerHostId: string
    workstreamId: string
    sequence: number
    importedAt: string
    importedBy: string | null
  }
  sourceDigest: string
  run: LegacyRunSummary
  stages: LegacyStageView[]
  totalStages: number
  nextStageCursor: string | null
}

type StreamRow = {
  ownerHostId: string
  workstreamId: string
  sequence: number
  digest: string
  importedAt: string
  importedBy: string | null
  runs: LegacyRun[]
}

const TABLE_SQL = `CREATE TABLE IF NOT EXISTS legacy_history_streams (
  project_key TEXT NOT NULL,
  owner_host_id TEXT NOT NULL,
  workstream_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  source_digest TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  imported_by TEXT,
  body_json TEXT NOT NULL,
  PRIMARY KEY (project_key, owner_host_id, workstream_id)
) STRICT`

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(1, Math.floor(value)))
}
function encodeCursor(offset: number, digest: string): string {
  return Buffer.from(JSON.stringify({ v: 1, o: offset, d: digest }), 'utf8').toString('base64url')
}
const cursorSchema = z.object({
  v: z.literal(1),
  o: z.number().int().nonnegative(),
  d: z.string()
})
const streamRowSchema = z.object({
  owner_host_id: z.string(),
  workstream_id: z.string(),
  sequence: z.number(),
  source_digest: z.string(),
  imported_at: z.string(),
  imported_by: z.string().nullable(),
  body_json: z.string()
})
type StreamRowData = {
  owner_host_id: string
  workstream_id: string
  sequence: number
  source_digest: string
  imported_at: string
  imported_by: string | null
  body_json: string
}

function sessionsCost(
  sessions: readonly LegacySession[],
  costs: ReadonlyMap<LegacySession, LegacyCost>
): LegacyCost {
  return aggregateLegacyCost(sessions.flatMap((session) => costs.get(session) ?? []))
}

function decodeCursor(cursor: string): { offset: number; digest: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    throw new Error('invalid_legacy_cursor')
  }
  const decoded = cursorSchema.safeParse(parsed)
  if (!decoded.success) {
    throw new Error('invalid_legacy_cursor')
  }
  return { offset: decoded.data.o, digest: decoded.data.d }
}

export class LegacyHistoryStore {
  constructor(private readonly db: LegacyHistoryDbLike) {
    this.db.exec(TABLE_SQL)
  }

  private parseRow(row: StreamRowData): StreamRow | null {
    const body = legacyLedgerSchema.safeParse(JSON.parse(row.body_json))
    if (!body.success) {
      return null
    }
    return {
      ownerHostId: row.owner_host_id,
      workstreamId: row.workstream_id,
      sequence: row.sequence,
      digest: row.source_digest,
      importedAt: row.imported_at,
      importedBy: row.imported_by,
      runs: body.data.runs
    }
  }

  /** All readable streams for a project, plus whether any stored row was corrupt. */
  private readRows(projectKey: string): { rows: StreamRow[]; degraded: boolean } {
    const raw = this.db
      .prepare(
        'SELECT owner_host_id, workstream_id, sequence, source_digest, imported_at, imported_by, body_json FROM legacy_history_streams WHERE project_key = ? ORDER BY owner_host_id, workstream_id'
      )
      .all(projectKey)
    const rows: StreamRow[] = []
    let degraded = false
    for (const item of raw) {
      const checked = streamRowSchema.safeParse(item)
      if (!checked.success) {
        degraded = true
        continue
      }
      try {
        const parsed = this.parseRow(checked.data)
        if (parsed) {
          rows.push(parsed)
        } else {
          degraded = true
        }
      } catch {
        degraded = true
      }
    }
    return { rows, degraded }
  }

  private projectDigest(rows: readonly StreamRow[]): string {
    return legacyDigest(rows.map((r) => [r.ownerHostId, r.workstreamId, r.sequence, r.digest]))
  }

  hasLegacyHistory(projectKey: string): boolean {
    return this.readRows(projectKey).rows.length > 0
  }

  /**
   * Explicit opt-in import of ONE export part (<= 32 KiB by construction).
   * The caller supplies the text; this store never scans a directory or opens
   * a database file, and never executes imported SQL.
   */
  importLegacyExport(
    projectKey: string,
    exportText: string,
    opts: {
      optIn: boolean
      importedBy?: string | null
      now?: string
      sourceRepoIds?: readonly string[]
    }
  ): LegacyImportSummary {
    if (!projectKey) {
      throw new Error('scope_denied')
    }
    const { rows } = this.readRows(projectKey)
    const existing = new Map<string, LegacyExistingStream>(
      rows.map((r) => [legacyStreamKey(r.ownerHostId, r.workstreamId), r])
    )
    const plan = planLegacyImport({
      projectKey,
      exportText,
      optIn: opts.optIn,
      sourceRepoIds: opts.sourceRepoIds,
      existing
    })
    if (!plan.writes.length) {
      return plan.summary
    }
    const now = opts.now ?? new Date().toISOString()
    const importedBy = opts.importedBy ? sanitizeToken(opts.importedBy) : null
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const upsert = this.db.prepare(
        `INSERT INTO legacy_history_streams(project_key, owner_host_id, workstream_id, sequence, source_digest, imported_at, imported_by, body_json)
         VALUES(?,?,?,?,?,?,?,?)
         ON CONFLICT(project_key, owner_host_id, workstream_id) DO UPDATE SET
           sequence=excluded.sequence, source_digest=excluded.source_digest,
           imported_at=excluded.imported_at, imported_by=excluded.imported_by, body_json=excluded.body_json`
      )
      for (const write of plan.writes) {
        upsert.run(
          projectKey,
          write.ownerHostId,
          write.workstreamId,
          write.sequence,
          write.digest,
          now,
          importedBy,
          JSON.stringify({
            version: 1,
            ownerHostId: write.ownerHostId,
            projectId: projectKey,
            workstreamId: write.workstreamId,
            sequence: write.sequence,
            runs: write.runs
          })
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return plan.summary
  }

  private summarize(
    row: StreamRow,
    run: LegacyRun,
    costs: ReadonlyMap<LegacySession, LegacyCost>
  ): LegacyRunSummary {
    return {
      source: 'legacy-import',
      runKey: JSON.stringify([row.ownerHostId, row.workstreamId, run.runId]),
      ownerHostId: row.ownerHostId,
      workstreamId: row.workstreamId,
      runId: run.runId,
      status: run.status,
      startedAt: run.startedAt,
      updatedAt: run.updatedAt,
      finishedAt: run.finishedAt,
      archivedAt: run.archivedAt,
      coverage: run.coverage,
      revision: run.revision,
      definitionId: displayId(run.definition.id),
      stageCount: run.stages.length,
      cost: sessionsCost(
        run.stages.flatMap(({ sessions }) => sessions),
        costs
      ),
      importedAt: row.importedAt,
      sourceDigest: row.digest,
      sequence: row.sequence
    }
  }

  /** One bounded page of summaries; carries no stages, diagnostics, or samples. */
  listLegacyRuns(
    projectKey: string,
    opts: { cursor?: string; limit?: number; status?: LegacyRun['status'] } = {}
  ): LegacyRunsPage {
    const { rows, degraded } = this.readRows(projectKey)
    const digest = this.projectDigest(rows)
    let offset = 0
    if (opts.cursor) {
      const decoded = decodeCursor(opts.cursor)
      if (decoded.digest !== digest) {
        throw new Error('stale_legacy_cursor')
      }
      offset = decoded.offset
    }
    const limit = clampLimit(opts.limit, LEGACY_PAGE_DEFAULT, LEGACY_PAGE_MAX)
    const summaries = rows
      .flatMap((row) => {
        const costs = legacySessionCosts(row.runs)
        return row.runs.map((run) => this.summarize(row, run, costs))
      })
      .filter((s) => !opts.status || s.status === opts.status)
      .sort((a, b) => {
        const byTime = Date.parse(b.startedAt) - Date.parse(a.startedAt)
        if (byTime) {
          return byTime
        }
        return a.runKey < b.runKey ? -1 : a.runKey > b.runKey ? 1 : 0
      })
    const page = summaries.slice(offset, offset + limit)
    const next = offset + limit
    return {
      runs: page,
      nextCursor: next < summaries.length ? encodeCursor(next, digest) : null,
      degraded,
      digest
    }
  }

  getLegacyRunDetail(
    projectKey: string,
    ref: { ownerHostId: string; workstreamId: string; runId: string },
    opts: { expectedDigest?: string; stageCursor?: string; stageLimit?: number } = {}
  ): LegacyRunDetail {
    const { rows } = this.readRows(projectKey)
    const row = rows.find(
      (r) => r.ownerHostId === ref.ownerHostId && r.workstreamId === ref.workstreamId
    )
    if (!row) {
      throw new Error('legacy_run_not_found')
    }
    if (opts.expectedDigest && opts.expectedDigest !== row.digest) {
      throw new Error('stale_legacy_history')
    }
    const run = row.runs.find((r) => r.runId === ref.runId)
    if (!run) {
      throw new Error('legacy_run_not_found')
    }
    let offset = 0
    if (opts.stageCursor) {
      const decoded = decodeCursor(opts.stageCursor)
      if (decoded.digest !== row.digest) {
        throw new Error('stale_legacy_history')
      }
      offset = decoded.offset
    }
    const limit = clampLimit(
      opts.stageLimit,
      LEGACY_DETAIL_STAGES_DEFAULT,
      LEGACY_DETAIL_STAGES_MAX
    )
    const costs = legacySessionCosts(row.runs)
    const stages = run.stages.slice(offset, offset + limit).map((stage) => ({
      stageId: stage.stageId,
      status: stage.status,
      attempts: stage.attempts,
      round: stage.round,
      openedAt: stage.openedAt,
      finishedAt: stage.finishedAt,
      cost: sessionsCost(stage.sessions, costs),
      sessions: stage.sessions.map((session) => ({
        attempt: session.attempt,
        sessionId: displayId(session.sessionId),
        memberId: session.memberId === null ? null : displayId(session.memberId),
        role: session.role,
        round: session.round,
        agent: session.agent,
        model: session.model,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        outcome: session.outcome,
        cost: sessionsCost([session], costs)
      })),
      decisions: stage.decisions.map((d) => ({
        ...d,
        id: displayId(d.id),
        optionId: d.optionId === null ? null : displayId(d.optionId)
      })),
      checks: stage.checks.map((c) => ({ ...c, memberId: displayId(c.memberId) }))
    }))
    const next = offset + limit
    return {
      source: 'legacy-import',
      readOnly: true,
      canResume: false,
      stream: {
        ownerHostId: row.ownerHostId,
        workstreamId: row.workstreamId,
        sequence: row.sequence,
        importedAt: row.importedAt,
        importedBy: row.importedBy === null ? null : sanitizeToken(row.importedBy)
      },
      sourceDigest: row.digest,
      run: this.summarize(row, run, costs),
      stages,
      totalStages: run.stages.length,
      nextStageCursor: next < run.stages.length ? encodeCursor(next, row.digest) : null
    }
  }
}
