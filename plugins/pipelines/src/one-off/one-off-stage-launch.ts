import type { PipelineStage } from '../domain/pipeline-schema'
import type { EnabledAgentDescriptor } from '../engine/cast-resolver'
import type { PipelineEngine } from '../engine/pipeline-engine'
import type { PipelineRunRecord, StageSessionRole } from '../engine/run-state'
import { sha256Hex } from '../store/pipelines-db'

// the plugin host exposes no agent catalog, so stages get the same default agent as a workstream's coordinator.
const ONE_OFF_STAGE_AGENTS: readonly EnabledAgentDescriptor[] = [
  { agent: 'claude', defaultModel: null, isStructuredNativeChat: true }
]

function stageRole(stage: PipelineStage): StageSessionRole {
  return stage.rounds?.mode === 'check-then-fix' ? 'check' : 'work'
}

function stageInstructions(stage: PipelineStage, role: StageSessionRole): string {
  if (stage.rounds?.mode === 'check-then-fix') {
    return (role === 'fix' ? stage.rounds.fix.prompt : stage.rounds.check.prompt) ?? stage.name
  }
  if (stage.rounds?.mode === 'single-agent') {
    return stage.rounds.agent.prompt ?? stage.name
  }
  return stage.prompt ?? `Execute stage ${stage.name}`
}

/** Builds the brief a one-off stage agent starts with: the stage's task, the owner's request, and how to hand the stage over. */
export function oneOffStageBrief(
  run: PipelineRunRecord,
  stage: PipelineStage,
  role: StageSessionRole
): string {
  const goal = run.oneOff?.goal.trim()
  const advanceInput = JSON.stringify({
    runId: run.runId,
    stageId: stage.id,
    handoffNote: 'What this stage produced, in a sentence or two.'
  })
  const verdictInput = JSON.stringify({
    runId: run.runId,
    stageId: stage.id,
    status: 'pass or fail',
    summary: 'What you found, in a sentence or two.'
  })
  const parts = [
    `You are running the ${stage.name} stage of the ${run.pipelineName} pipeline.`,
    stageInstructions(stage, role),
    goal ? `The owner wants:\n${goal}` : null,
    stage.gate.kind === 'reviewer' && role === 'check'
      ? `You are the reviewer. Record your verdict before handing the stage over:\nquirky plugin call quirky.pipelines stage_verdict --project ${JSON.stringify(run.projectKey)} --input '${verdictInput}' --json`
      : null,
    `When this stage is done, hand it over so the pipeline can check it and move on:\nquirky plugin call quirky.pipelines stage_advance --project ${JSON.stringify(run.projectKey)} --input '${advanceInput}' --json`
  ]
  return parts.filter((part): part is string => part !== null).join('\n\n')
}

// thrown before the workstream was asked to start anything, so no agent can be running.
const REFUSED_BEFORE_START = [
  'worker_start_refused:',
  'scope_unreachable:',
  'member_not_in_scope',
  'stale_scope_epoch'
]

function refusalReason(message: string): string {
  if (message.startsWith('worker_start_refused:')) {
    return message.replace(/^worker_start_refused:[a-z_]+: /, '').slice(0, 300)
  }
  if (message.startsWith('scope_unreachable:')) {
    return 'its workstream could not be reached from where the run started. If you started it from an issue, update the Issues plugin.'
  }
  return 'its workstream changed while the run was starting.'
}

export type OneOffStageLaunch =
  | { status: 'started' | 'not-needed' | 'decision-filed' }
  | { status: 'refused'; reason: string }
  | { status: 'unknown' }

/**
 * Starts an agent on a one-off run's open stage, since a one-off scope has no coordinator to do it.
 * Never throws. `refused` means no agent started; `unknown` means one may be running, so the caller
 * must not launch again.
 */
export async function launchOneOffStageAgent(
  engine: PipelineEngine,
  run: PipelineRunRecord,
  memberKey: string
): Promise<OneOffStageLaunch> {
  if (run.status !== 'running' || !run.oneOff || !run.currentStageId) {
    return { status: 'not-needed' }
  }
  const stage = run.definition.stages.find((candidate) => candidate.id === run.currentStageId)
  const state = stage ? run.stages[stage.id] : undefined
  if (!stage || !state || state.sessions.some((session) => session.outcome === 'running')) {
    return { status: 'not-needed' }
  }
  const role = stageRole(stage)
  try {
    const launched = await engine.launchStageWorker(run.projectKey, {
      runId: run.runId,
      stageId: stage.id,
      memberKey,
      role,
      operationId: `stage_${sha256Hex(`${run.runId}:${stage.id}:${state.attempts}:${state.round}:${role}`).slice(0, 24)}`,
      enabledAgents: ONE_OFF_STAGE_AGENTS,
      promptOverride: oneOffStageBrief(run, stage, role)
    })
    return { status: launched.status }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('Could not start the one-off stage agent', run.runId, stage.id, error)
    if (REFUSED_BEFORE_START.some((prefix) => message.startsWith(prefix))) {
      return {
        status: 'refused',
        reason: `Claude could not start on ${stage.name}: ${refusalReason(message)} The run was stopped, so start it again once that is fixed.`
      }
    }
    return { status: 'unknown' }
  }
}
