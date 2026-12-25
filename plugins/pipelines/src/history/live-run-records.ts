import type { ResourceRecord } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type {
  ExportedRunSummary,
  ExportedStageDetail,
  RunCost
} from '../contracts/pipelines-exports-v1'
import { readRunPositions } from '../store/run-live-positions'
import type { PipelinesDb } from '../store/pipelines-db'
import { readRecentRuns } from './live-recent-runs'
import { readLiveRunCost } from './live-run-cost'
import { liveMemberId, readLiveVerification } from './live-run-verification'
import { STAGE_PAGE_SIZE, type RunHistoryStore } from './run-history'

/**
 * `run` and `run-stage` carry costs. The others are types of their own, not versions of `run`,
 * because a reader picks its versions but the provider picks the consumers of a type.
 */
export const LIVE_RUN_TYPES = [
  'run',
  'run-status',
  'run-stage',
  'run-cost',
  'run-verification',
  'recent-runs'
] as const
export type LiveRunType = (typeof LIVE_RUN_TYPES)[number]

/** Names one page of one stage, so a reader loads the checks and sessions that it shows. */
export function liveStageKey(runId: string, ordinal: number, page = 0): string {
  return `${runId}.${ordinal}${page > 0 ? `.${page}` : ''}`
}

/** `items` is the length of the stage's longest list. An empty stage still has one page. */
export function liveStagePages(items: number): number {
  return Math.max(1, Math.ceil(items / STAGE_PAGE_SIZE))
}

export type LiveRunRecords = {
  /** Where the resource last changed, counting costs only when it carries them. */
  revision: number
  records: (ResourceRecord & { position: number })[]
  /** Null when this type has no costs, so nothing else about the answer may depend on them. */
  cost: RunCost | null
  /** Tells how long a cost may be missing. Null for a list of runs. */
  startedAt: string | null
}

const stageRows = z.array(
  z.object({
    stageId: z.string(),
    ordinal: z.number(),
    gates: z.number(),
    checks: z.number(),
    sessions: z.number(),
    decisions: z.number(),
    pendingDecision: z.string().nullable()
  })
)
type StageRow = z.infer<typeof stageRows>[number]

function readStageRows(store: PipelinesDb, projectKey: string, runId: string): StageRow[] {
  return stageRows.parse(
    store.db
      .prepare(
        `SELECT stage_id AS stageId, ordinal,
                json_array_length(gates_json) AS gates,
                json_array_length(checks_json) AS checks,
                json_array_length(sessions_json) AS sessions,
                json_array_length(decisions_json) AS decisions,
                (SELECT json_extract(value, '$.kind') FROM json_each(decisions_json)
                 WHERE json_extract(value, '$.state') = 'pending' LIMIT 1) AS pendingDecision
         FROM run_history_stages WHERE project_key = ? AND run_id = ?`
      )
      .all(projectKey, runId)
  )
}

function readLastEventId(store: PipelinesDb, projectKey: string, runId: string): string | null {
  const row = store.db
    .prepare(
      `SELECT event_id AS id FROM run_events WHERE project_key = ? AND run_id = ?
       ORDER BY seq DESC LIMIT 1`
    )
    .get(projectKey, runId)
  return typeof row?.id === 'string' ? row.id : null
}

/** Without `coverage`, which v1 derives from the cost. */
function runValue(run: ExportedRunSummary, lastEventId: string | null) {
  const { runId, scopeId, pipelineId, pipelineName, oneOff, status, currentStageId } = run
  const { definition, revision, startedAt, updatedAt, finishedAt, archivedAt } = run
  return {
    runId,
    scopeId,
    pipelineId,
    pipelineName,
    oneOff,
    status,
    currentStageId,
    definition: { ...definition },
    revision,
    startedAt,
    updatedAt,
    finishedAt,
    archivedAt,
    /** A `runs.changes` cursor. Every later event of this run comes after it. */
    lastEventId
  }
}

function stageSummary(stage: ExportedStageDetail, row: StageRow) {
  const { stageId, name, status, attempts, round, openedAt, finishedAt } = stage
  const { ordinal, gates, checks, sessions, decisions, pendingDecision } = row
  return {
    stageId,
    name,
    ordinal,
    status,
    attempts,
    round,
    openedAt,
    finishedAt,
    pendingDecision,
    totals: { gates, checks, sessions, decisions }
  }
}

function stageDetail(runId: string, stage: ExportedStageDetail) {
  const memberId = (key: string | null) => (key === null ? null : liveMemberId(runId, key))
  return {
    gates: stage.gates,
    checks: stage.checks.map(({ memberKey, outcome, attempt, round, at, diagnostic }) => ({
      memberId: memberId(memberKey),
      outcome,
      attempt,
      round,
      at,
      diagnostic
    })),
    sessions: stage.sessions.map((session) => {
      const { sessionId, role, attempt, round, agent, model } = session
      const { startedAt, endedAt, outcome, cost } = session
      return {
        sessionId,
        memberId: memberId(session.memberKey),
        role,
        attempt,
        round,
        agent,
        model,
        startedAt,
        endedAt,
        outcome,
        cost
      }
    }),
    decisions: stage.decisions.map(({ id, kind, state, by, at, round, optionId }) => ({
      id,
      kind,
      state,
      by,
      at,
      round,
      optionId
    }))
  }
}

/** Null for a run or stage that this project doesn't have, whether or not another one does. */
export function readLiveRunRecords(
  store: PipelinesDb,
  history: RunHistoryStore,
  projectKey: string,
  type: LiveRunType,
  key: string
): LiveRunRecords | null {
  if (type === 'run-cost') {
    return readLiveRunCost(store, history, projectKey, key)
  }
  if (type === 'run-verification') {
    return readLiveVerification(store, projectKey, key)
  }
  if (type === 'recent-runs') {
    return readRecentRuns(store, projectKey, key)
  }
  // A run ID has no dot.
  const [runId = '', , pageText = '0'] = type === 'run-stage' ? key.split('.') : [key]
  const page = Number(pageText)
  const detail = history.getRunDetail(projectKey, runId, { page })
  if (!detail) {
    return null
  }
  const { run } = detail
  const hasCost = type !== 'run-status'
  const positions = readRunPositions(store.db, projectKey, runId, hasCost ? 'total' : 'progress')
  const rows = new Map(readStageRows(store, projectKey, runId).map((row) => [row.stageId, row]))
  const stages = detail.stages.flatMap((stage) => {
    const row = rows.get(stage.stageId)
    if (!row) {
      return []
    }
    const summary = stageSummary(stage, row)
    const value = hasCost ? { ...summary, cost: stage.cost } : summary
    const pages = liveStagePages(Math.max(row.checks, row.sessions, row.decisions))
    return [{ stage, pages, ordinal: row.ordinal, value, position: positions.stage(stage.stageId) }]
  })
  if (type === 'run-stage') {
    const open = stages.find(
      ({ ordinal, pages }) => page < pages && key === liveStageKey(runId, ordinal, page)
    )
    return open
      ? {
          revision: open.position,
          records: [
            {
              id: 'stage',
              position: open.position,
              value: { ...open.value, ...stageDetail(runId, open.stage) }
            }
          ],
          cost: open.stage.cost,
          startedAt: run.startedAt
        }
      : null
  }
  const summary = runValue(run, readLastEventId(store, projectKey, runId))
  return {
    revision: positions.newest,
    records: [
      {
        id: 'run',
        position: positions.run,
        value: hasCost ? { ...summary, cost: run.cost } : summary
      },
      ...stages.map(({ ordinal, value, position }) => ({ id: `stage.${ordinal}`, position, value }))
    ],
    cost: hasCost ? run.cost : null,
    startedAt: run.startedAt
  }
}
