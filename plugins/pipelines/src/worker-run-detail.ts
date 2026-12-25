import type { Context } from '@quirky/plugin-sdk'
import { createRequestScopePort } from './engine/scope-port'
import { stageAdviceSummary } from './engine/stage-referee'
import { readStageWait } from './engine/stage-wait-status'
import { withStageCompletions } from './history/stage-completion'
import { oneOffLaunchState } from './one-off/one-off-launch-state'
import { recheckSummary } from './replay/recheck-records'
import type { OpenedPluginContext } from './worker-providers'

/** All that Run History shows of one run. */
export async function readRunDetailPanel(
  context: Context,
  { history, runs }: OpenedPluginContext,
  projectKey: string,
  runId: string
) {
  const run = runs.getRun(projectKey, runId)
  const detail = withStageCompletions(history.getRunDetail(projectKey, runId), run)
  return (
    detail && {
      ...detail,
      launch: oneOffLaunchState(runs, run),
      handoffs: runs.replay.handoffs(projectKey, runId),
      ...(run && recheckSummary(run, () => runs.replay.ledger.records(projectKey, runId))),
      wait: await readStageWait(createRequestScopePort(context), run),
      stages: detail.stages.map((stage) => ({
        ...stage,
        advice: stageAdviceSummary(run, stage.stageId)
      }))
    }
  )
}
