import { z } from 'zod'
import type { PipelineRunRecord } from '../engine/run-state'
import type { PipelineRunStore } from '../engine/run-store'

const capturedRecord = z.strictObject({
  type: z.enum(['run', 'output']),
  id: z.string().min(1).max(256)
})

type HeldRecord = { state: 'found'; title: string; revision: string } | { state: 'missing' }

export type RunOutput = { id: string; stageId: string; path: string }

/** The files that the finished stages of a run declared as their outputs. */
export function runOutputs({ runId, definition, stages }: PipelineRunRecord): RunOutput[] {
  return definition.stages
    .filter(({ id }) => stages[id]?.status === 'passed')
    .flatMap(({ id: stageId, outputs }) =>
      outputs.map(({ key, path }) => ({ id: [runId, stageId, key].join('/'), stageId, path }))
    )
}

/** Answers `captures.resolve`: what a run or an output of this project is, and at which revision. */
export function resolveCapture(
  runs: Pick<PipelineRunStore, 'getRun'>,
  projectKey: string,
  input: unknown
): HeldRecord {
  const { type, id } = capturedRecord.parse(input)
  const run = runs.getRun(projectKey, type === 'run' ? id : (id.split('/')[0] ?? ''))
  if (!run) {
    return { state: 'missing' }
  }
  const revision = String(run.revision)
  if (type === 'run') {
    return { state: 'found', title: `${run.pipelineName} · ${run.runId}`, revision }
  }
  const output = runOutputs(run).find((candidate) => candidate.id === id)
  return output
    ? {
        state: 'found',
        title: `${output.path} · ${run.pipelineName}`.slice(0, 300),
        revision
      }
    : { state: 'missing' }
}

/** Outputs of one run in `runs.recent`. A run that has more says how many. */
const MAX_LISTED_OUTPUTS = 10

const recentRunsInput = z.strictObject({ limit: z.int().min(1).max(10).default(5) })

/** Answers `runs.recent`: what ran last and which files it declared, without costs or sessions. */
export function listRecentRuns(
  runs: Pick<PipelineRunStore, 'listRecentRuns'>,
  projectKey: string,
  input: unknown
) {
  const recent = runs.listRecentRuns(projectKey, recentRunsInput.parse(input ?? {}).limit)
  return {
    total: recent.total,
    runs: recent.runs.map((run) => {
      const outputs = runOutputs(run)
      return {
        runId: run.runId,
        pipelineName: run.pipelineName,
        status: run.status,
        startedAt: run.startedAt,
        updatedAt: run.updatedAt,
        finishedAt: run.finishedAt,
        outputs: outputs.slice(0, MAX_LISTED_OUTPUTS).map(({ id, path }) => ({ id, path })),
        outputCount: outputs.length
      }
    })
  }
}
