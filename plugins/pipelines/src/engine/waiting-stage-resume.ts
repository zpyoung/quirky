import { launchOneOffStageAgent, oneOffStageAgentRole } from '../one-off/one-off-stage-launch'
import type { PipelineEngine } from './pipeline-engine'
import { openInteractiveStage } from './interactive-stage'
import type { RunRecoveryGuard } from './run-recovery-guard'
import type { PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { sendStageFiling } from './stage-decision-filing'

type ResumeDeps = { runs: PipelineRunStore; engine: PipelineEngine; scope: WorkstreamsScopePort }

function currentStage(run: PipelineRunRecord) {
  return run.definition.stages.find((stage) => stage.id === run.currentStageId)
}

/** Sends the current stage's saved question again, unchanged. Never throws. */
export async function resendSavedQuestion(
  { runs, scope }: Pick<ResumeDeps, 'runs' | 'scope'>,
  run: PipelineRunRecord
): Promise<void> {
  const stage = currentStage(run)
  const filing = stage && run.stages[stage.id]?.filing
  if (!filing) {
    return
  }
  try {
    await sendStageFiling(runs, scope, run, stage, filing, new Date().toISOString())
  } catch (error) {
    console.error('Could not send the saved stage question', run.runId, error)
  }
}

/** Starts the agent a one-off run's stage is due, under the ID an earlier ask already used. */
export async function startDueAgent(
  engine: PipelineEngine,
  run: PipelineRunRecord,
  memberKey: string
): Promise<void> {
  const launch = await launchOneOffStageAgent(engine, run, memberKey)
  if (launch.status === 'refused') {
    console.error(
      'Could not start the next one-off stage agent',
      run.runId,
      run.currentStageId,
      launch.reason
    )
  }
}

async function resumeWaitingStage(
  projectKey: string,
  runId: string,
  deps: ResumeDeps
): Promise<void> {
  // read again, since an earlier run's requests gave this one time to move or stop.
  const run = deps.runs.getRun(projectKey, runId)
  const stage = run && currentStage(run)
  if (run?.status !== 'running' || !stage) {
    return
  }
  if (run.stages[stage.id]?.filing) {
    await resendSavedQuestion(deps, run)
    return
  }
  if (!run.oneOff) {
    await openInteractiveStage(deps.engine, deps.scope, run).catch((error: unknown) => {
      console.error('Could not open interactive stage', runId, error)
    })
    return
  }
  if (!oneOffStageAgentRole(run, stage)) {
    return
  }
  const fetched = await deps.scope.get(projectKey, run.scopeId).catch((error: unknown) => {
    console.error('Could not read the one-off scope', run.runId, error)
    return null
  })
  const memberKey = fetched?.found ? fetched.snapshot.members[0]?.memberKey : undefined
  // the stage may have moved meanwhile, and a launch now would discard a check that has started.
  const latest = deps.runs.getRun(projectKey, runId)
  if (memberKey && latest) {
    await startDueAgent(deps.engine, latest, memberKey)
  }
}

/**
 * Sends each running run's saved question again, since a stage waiting on one may have no caller
 * left to retry, and starts the agent a one-off run's current stage is waiting for after an
 * approval or a hand-over moved it on. At most one of the two per run. Runs from the background
 * tick only, because starting the next agent ends the earlier one, which may be calling a tool.
 * A run that a person is reconciling is left to them until the next tick.
 */
export async function resumeWaitingStages(
  projectKey: string,
  { guard, ...deps }: ResumeDeps & { guard: RunRecoveryGuard },
  deadline: number
): Promise<void> {
  for (const runId of deps.runs.listRunningRunIds(projectKey)) {
    if (Date.now() >= deadline) {
      return
    }
    await guard.hold(projectKey, runId, () => resumeWaitingStage(projectKey, runId, deps))
  }
}
