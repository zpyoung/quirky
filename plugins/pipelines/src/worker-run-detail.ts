import type { Context } from '@quirky/plugin-sdk'
import { stageAdviceSummary } from './engine/stage-referee'
import { runOutputs } from './history/captured-records'
import { withStageCompletions } from './history/stage-completion'
import { oneOffLaunchState } from './one-off/one-off-launch-state'
import { recheckSummary } from './replay/recheck-records'
import type { OpenedPluginContext } from './worker-providers'
import { panelStopBlock, readRunRecovery, type RunRecoveryMemory } from './worker-run-recovery'

/** All that Run History shows of one run. */
export async function readRunDetailPanel(
  context: Context,
  { history, runs }: OpenedPluginContext,
  projectKey: string,
  runId: string,
  memory: RunRecoveryMemory
) {
  const { run, wait, recovery } = await readRunRecovery(
    context,
    runs,
    projectKey,
    runId,
    memory,
    'panel'
  )
  const detail = withStageCompletions(history.getRunDetail(projectKey, runId), run)
  return (
    detail && {
      ...detail,
      launch: oneOffLaunchState(runs, run),
      handoffs: runs.replay.handoffs(projectKey, runId),
      ...(run ? { outputs: runOutputs(run) } : {}),
      ...(run && recheckSummary(run, () => runs.replay.ledger.records(projectKey, runId))),
      wait,
      recovery,
      stopBlock: panelStopBlock(context),
      stages: detail.stages.map((stage) => ({
        ...stage,
        advice: stageAdviceSummary(run, stage.stageId)
      }))
    }
  )
}
