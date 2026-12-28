import { sha256Hex } from '../store/pipelines-db'
import type { PipelineEngine } from './pipeline-engine'
import type { PipelineRunRecord } from './run-state'
import type { WorkstreamsScopePort } from './scope-port'

/** The coordinator launches ordinary workers. Interactive stages get one session for the owner. */
export async function openInteractiveStage(
  engine: PipelineEngine,
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord
): Promise<void> {
  if (run.oneOff || !run.currentStageId || run.status !== 'running') {
    return
  }
  const stage = run.definition.stages.find(({ id }) => id === run.currentStageId)
  const state = run.stages[run.currentStageId]
  if (
    !stage?.interactive ||
    !state ||
    state.sessions.length ||
    state.filing ||
    (state.status !== 'open' && state.status !== 'in-round')
  ) {
    return
  }
  const current = await scope.get(run.projectKey, run.scopeId)
  if (
    !current.found ||
    !current.snapshot.active ||
    !current.snapshot.orchestratorSessionId ||
    current.snapshot.lifecycleEpoch !== run.scopeEpoch
  ) {
    return
  }
  const home = current.snapshot.members.find(({ ownership }) => ownership === 'home')
  if (!home) {
    return
  }
  const operationId = `interactive_${sha256Hex(JSON.stringify([run.runId, stage.id, state.attempts, state.round, state.decisions.length])).slice(0, 32)}`
  await engine.launchStageWorker(run.projectKey, {
    runId: run.runId,
    stageId: stage.id,
    role: 'work',
    memberKey: home.memberKey,
    operationId,
    promptOverride: [
      `Work with the owner on ${stage.name} in ${run.pipelineName}. Read brief.md for the workstream goal.`,
      stage.prompt,
      `When ready, use stage_handoff in quirky.pipelines for run ${run.runId}, stage ${stage.id}. The owner can ask to advance from Workstreams.`
    ]
      .filter(Boolean)
      .join('\n\n')
  })
}
