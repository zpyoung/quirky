import { createHash } from 'node:crypto'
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

export function subscribeToPipelineRuns(
  options: PluginServiceOptions,
  publish: (change: { runId: string; revision: string }) => void
) {
  const { api2, projectId, currentRuns, subscribeToRuns } = options
  if (!api2 || !projectId || !currentRuns || !subscribeToRuns) {
    return undefined
  }
  return new PluginPipelineRuns(projectId, currentRuns).subscribe(subscribeToRuns, publish)
}

export class PluginPipelineRuns {
  constructor(
    private readonly projectId: string,
    private readonly current: (projectId: string) => CurrentRun[]
  ) {}

  subscribe(
    onChange: (listener: (id: string) => void) => () => void,
    publish: (change: { runId: string; revision: string }) => void
  ): () => void {
    const revisions = new Map(
      this.current(this.projectId).map(({ workstreamId, run }) => [
        workstreamId,
        { runId: run.id, revision: run.updatedAt }
      ])
    )
    return onChange((id) => {
      const previous = revisions.get(id)
      const current = this.current(this.projectId).find((row) => row.workstreamId === id)
      if (previous && previous.runId !== current?.run.id) {
        revisions.delete(id)
        publish({ runId: previous.runId, revision: 'removed' })
      }
      if (
        current &&
        (previous?.runId !== current.run.id || previous.revision !== current.run.updatedAt)
      ) {
        const change = { runId: current.run.id, revision: current.run.updatedAt }
        revisions.set(id, change)
        publish(change)
      }
    })
  }

  list(input: z.output<typeof runListParams>): z.output<typeof runListResult> {
    const rows = this.current(this.projectId)
      .map(summary)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.runId.localeCompare(b.runId))
    const { items, cursor } = page(rows, input.limit, [this.projectId, rows], input.cursor)
    return { runs: items, cursor, coverage: 'current' }
  }

  get(input: z.output<typeof runGetParams>): z.output<typeof runGetResult> {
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
