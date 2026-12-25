import type { PipelinesDb } from '../store/pipelines-db'
import { readRunPositions } from '../store/run-live-positions'
import type { LiveRunRecords } from './live-run-records'
import type { LiveRunCost } from './run-delivery-sources'
import type { RunHistoryStore } from './run-history'

/** One run's costs, with nothing else in it that moves when the run does. */
export function readLiveRunCost(
  store: PipelinesDb,
  history: RunHistoryStore,
  projectKey: string,
  runId: string
): LiveRunRecords | null {
  const detail = history.getRunDetail(projectKey, runId)
  if (!detail) {
    return null
  }
  const { cost, startedAt } = detail.run
  const value: LiveRunCost = {
    runId,
    cost,
    stages: detail.stages.flatMap(({ stageId, cost: spent }) =>
      spent.quality === 'unavailable' ? [] : [{ stageId, cost: spent }]
    )
  }
  const newest = (kind: 'progress' | 'total') =>
    readRunPositions(store.db, projectKey, runId, kind).newest
  // Every change moves the total, so what progress didn't move is the number of cost changes.
  const revision = newest('total') - newest('progress')
  return { revision, records: [{ id: 'cost', position: revision, value }], cost, startedAt }
}
