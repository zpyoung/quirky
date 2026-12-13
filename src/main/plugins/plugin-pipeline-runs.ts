import type { HistoryRun } from '../../shared/fork-workstreams/pipeline-history'
import { aggregateCost, attemptCosts } from '../fork-workstreams/pipeline-history-store'
import { createHash } from 'node:crypto'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginService } from './plugin-service'
import type { PluginServiceOptions } from './plugin-service-options'
import type { z } from 'zod'
import type {
  runListParams,
  runListResult,
  runGetParams,
  runGetResult
} from '../../shared/plugins/plugin-host-api'
import type {
  PipelineRun,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'

type Stage = Pick<StageRunState, 'status' | 'stageId' | 'attempts' | 'round' | 'gateResults'>
export type CurrentRun = {
  sequence?: number
  workstreamId: string
  run: Pick<PipelineRun, 'id' | 'appliedAt' | 'updatedAt' | 'status'> & {
    stages: Record<string, Stage>
  }
}

function summary({ workstreamId, run }: CurrentRun) {
  return {
    workstreamId,
    runId: run.id,
    status: run.status,
    startedAt: run.appliedAt,
    updatedAt: run.updatedAt
  }
}

function stageDetails(stage: HistoryRun['stages'][number], costs: ReturnType<typeof attemptCosts>) {
  const { sessions, decisions, checks, ...rest } = stage
  const cost = aggregateCost(sessions.map((s) => costs.get(s)!))
  const count = Math.max(
    1,
    Math.ceil(Math.max(sessions.length, decisions.length, checks.length) / 10)
  )
  return Array.from({ length: count }, (_, i) => {
    const start = i * 10,
      end = start + 10
    const results = checks.slice(start, end)
    return {
      ...rest,
      cost,
      gates: results.map((c) => c.outcome),
      moreGates: checks.length > end,
      checks: results,
      decisions: decisions.slice(start, end),
      sessions: sessions.slice(start, end).map((s) => {
        const { usage: _usage, ...session } = s
        return { ...session, cost: costs.get(s)! }
      })
    }
  })
}

function page<T>(rows: T[], limit: number, scope: unknown, cursor?: string) {
  const revision = createHash('sha256').update(JSON.stringify(scope)).digest('base64url')
  const offset = cursor === undefined ? 0 : Number(cursor.split('.')[1])
  if (
    cursor !== undefined &&
    (!Number.isSafeInteger(offset) ||
      offset < 1 ||
      offset >= rows.length ||
      cursor !== `${revision}.${offset}`)
  ) {
    throw new Error('cursor_expired')
  }
  return {
    items: rows.slice(offset, offset + limit),
    cursor: offset + limit < rows.length ? `${revision}.${offset + limit}` : null
  }
}

export function syncPipelineRunEvents(
  service: PluginService,
  approved: ValidDiscoveredPlugin[],
  stop?: () => void
) {
  const { projectId, currentRuns, subscribeToRuns } = service.options
  if (
    !projectId ||
    !currentRuns ||
    !subscribeToRuns ||
    !approved.some((plugin) =>
      plugin.manifest.contributes.events.some((event) => event.on === 'pipeline.run.changed')
    )
  ) {
    stop?.()
    return undefined
  }
  return (
    stop ??
    new PluginPipelineRuns(projectId, currentRuns).subscribe(subscribeToRuns, (change) =>
      service.emitEvent('pipeline.run.changed', change)
    )
  )
}

export class PluginPipelineRuns {
  constructor(
    private readonly projectId: string,
    private readonly current: (projectId: string) => CurrentRun[],
    private readonly history?: PluginServiceOptions['pipelineHistory']
  ) {}

  subscribe(
    onChange: (listener: (id: string) => void) => () => void,
    publish: (change: { runId: string; revision: string }) => void
  ): () => void {
    const revisions = new Map(
      this.current(this.projectId).map(({ workstreamId, run, sequence }) => [
        workstreamId,
        { runId: run.id, revision: sequence === undefined ? run.updatedAt : String(sequence) }
      ])
    )
    return onChange((id) => {
      const previous = revisions.get(id)
      const current = this.current(this.projectId).find((row) => row.workstreamId === id)
      if (previous && previous.runId !== current?.run.id) {
        revisions.delete(id)
        publish({ runId: previous.runId, revision: 'removed' })
      }
      const revision =
        current?.sequence === undefined ? current?.run.updatedAt : String(current.sequence)
      if (
        current &&
        revision &&
        (previous?.runId !== current.run.id || previous.revision !== revision)
      ) {
        const change = { runId: current.run.id, revision }
        revisions.set(id, change)
        publish(change)
      }
    })
  }

  private snapshot() {
    const history = this.history?.(this.projectId)
    const costs = attemptCosts(history?.runs ?? [])
    const summaries = (history?.runs ?? []).map(({ stages, ...metadata }) => ({
      ...metadata,
      cost: aggregateCost(stages.flatMap((s) => s.sessions.map((session) => costs.get(session)!)))
    }))
    const known = new Set(summaries.map((s) => s.runId))
    const fallback = this.current(this.projectId)
      .filter((r) => !known.has(r.run.id))
      .map(summary)
    const coverage = history?.degraded
      ? ('degraded' as const)
      : history && !fallback.length
        ? ('history' as const)
        : ('current' as const)
    return { history, coverage, rows: [...summaries, ...fallback], costs }
  }

  list(input: z.output<typeof runListParams>): z.output<typeof runListResult> {
    const snapshot = this.snapshot()
    const rows = snapshot.rows
      .filter((r) => !input.status || r.status === input.status)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.runId.localeCompare(b.runId))
    const { items, cursor } = page(
      rows,
      input.limit,
      [this.projectId, input.status, rows],
      input.cursor
    )
    return { runs: items, cursor, coverage: snapshot.coverage }
  }

  get(input: z.output<typeof runGetParams>): z.output<typeof runGetResult> {
    if (this.history) {
      const { history, rows, costs } = this.snapshot()
      const record = history?.runs.find((r) => r.runId === input.runId)
      const run = rows.find((r) => r.runId === input.runId)
      if (record && run) {
        const chunks = record.stages.flatMap((stage) => stageDetails(stage, costs))
        const { items, cursor } = page(chunks, 4, [this.projectId, run], input.cursor)
        return { run, stages: items, cursor }
      }
    }
    const record = this.current(this.projectId).find(({ run }) => run.id === input.runId)
    if (!record) {
      throw new Error('run unavailable')
    }
    const run = summary(record)
    const { items, cursor } = page(
      Object.values(record.run.stages),
      50,
      [this.projectId, run],
      input.cursor
    )
    const stages = items.map(({ stageId, status, attempts, round, gateResults }) => ({
      stageId,
      status,
      attempts,
      round,
      gates: gateResults.slice(0, 100).map((g) => g.status),
      moreGates: gateResults.length > 100
    }))
    return { run, stages, cursor }
  }
}

export function bindRunHistory(options: PluginServiceOptions, projectId?: string) {
  return {
    resolveSession: async (runId: string, sessionId: string) =>
      projectId ? (options.resolveSession?.(projectId, runId, sessionId) ?? null) : null,
    pipelineRuns:
      projectId && options.currentRuns
        ? new PluginPipelineRuns(projectId, options.currentRuns, options.pipelineHistory)
        : undefined
  }
}
