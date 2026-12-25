import { launchOneOffStageAgent, oneOffStageAgentRole } from '../one-off/one-off-stage-launch'
import type { PipelineEngine } from './pipeline-engine'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { sendStageFiling } from './stage-decision-filing'

/**
 * Sends each running run's saved question again, since a stage waiting on one may have no caller
 * left to retry, and starts the agent a one-off run's current stage is waiting for after an
 * approval or a hand-over moved it on. At most one of the two per run. Runs from the background
 * tick only, because starting the next agent ends the earlier one, which may be calling a tool.
 */
export async function resumeWaitingStages(
  projectKey: string,
  deps: { runs: PipelineRunStore; engine: PipelineEngine; scope: WorkstreamsScopePort },
  deadline: number
): Promise<void> {
  for (const runId of deps.runs.listRunningRunIds(projectKey)) {
    if (Date.now() >= deadline) {
      return
    }
    // read again, since an earlier run's requests gave this one time to move or stop.
    const run = deps.runs.getRun(projectKey, runId)
    const stage = run?.definition.stages.find((candidate) => candidate.id === run.currentStageId)
    if (run?.status !== 'running' || !stage) {
      continue
    }
    const filing = run.stages[stage.id]?.filing
    if (filing) {
      const nowIso = new Date().toISOString()
      await sendStageFiling(deps.runs, deps.scope, run, stage, filing, nowIso).catch(
        (error: unknown) => {
          console.error('Could not send the saved stage question', run.runId, error)
        }
      )
      continue
    }
    if (!run.oneOff || !oneOffStageAgentRole(run, stage)) {
      continue
    }
    const fetched = await deps.scope.get(projectKey, run.scopeId).catch((error: unknown) => {
      console.error('Could not read the one-off scope', run.runId, error)
      return null
    })
    const memberKey = fetched?.found ? fetched.snapshot.members[0]?.memberKey : undefined
    // the stage may have moved meanwhile, and a launch now would discard a check that has started.
    const latest = deps.runs.getRun(projectKey, runId)
    if (!memberKey || !latest) {
      continue
    }
    const launch = await launchOneOffStageAgent(deps.engine, latest, memberKey)
    if (launch.status === 'refused') {
      console.error(
        'Could not start the next one-off stage agent',
        run.runId,
        stage.id,
        launch.reason
      )
    }
  }
}
