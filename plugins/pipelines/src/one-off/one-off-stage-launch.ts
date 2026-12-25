import { scopeStartWorkerParams } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { EnabledAgentDescriptor } from '../engine/cast-resolver'
import type { PipelineEngine } from '../engine/pipeline-engine'
import type { PipelineRunRecord, StageRunState, StageSessionRole } from '../engine/run-state'
import { sha256Hex } from '../store/pipelines-db'

// the plugin host exposes no agent catalog, so stages get the same default agent as a workstream's coordinator.
export const ONE_OFF_STAGE_AGENTS: readonly EnabledAgentDescriptor[] = [
  { agent: 'claude', defaultModel: null, isStructuredNativeChat: true }
]

function stageRole(stage: PipelineStage): StageSessionRole {
  return stage.rounds?.mode === 'check-then-fix' ? 'check' : 'work'
}

function stageInstructions(stage: PipelineStage, role: StageSessionRole): string {
  if (role === 'check' && !stage.rounds) {
    const outputs = stage.outputs.map((output) => output.path).join(', ')
    return [
      `Another agent did this stage's work${outputs ? ` and wrote ${outputs}` : ''}. Its task was: ${stage.prompt ?? stage.name}`,
      'Review that work against what the stage was asked to do and what the owner wants. Change no files: only judge it.'
    ].join('\n')
  }
  if (stage.rounds?.mode === 'check-then-fix') {
    return (role === 'fix' ? stage.rounds.fix.prompt : stage.rounds.check.prompt) ?? stage.name
  }
  if (stage.rounds?.mode === 'single-agent') {
    return stage.rounds.agent.prompt ?? stage.name
  }
  return stage.prompt ?? `Execute stage ${stage.name}`
}

type BriefRun = Pick<PipelineRunRecord, 'runId' | 'projectKey' | 'pipelineName'> & {
  oneOff?: Pick<
    NonNullable<PipelineRunRecord['oneOff']>,
    'goal' | 'workspaceId' | 'launchFence'
  > | null
}

/** Whether every brief this run could send stays within what an agent start accepts. */
export function oneOffBriefsFit(run: BriefRun, stages: readonly PipelineStage[]): boolean {
  // as long as a real launch ID, which isn't known before the run is.
  const launch = `stage_${'0'.repeat(24)}`
  return stages.every((stage) =>
    (['work', 'check', 'fix'] as const).every((role) => {
      const brief = oneOffStageBrief(run, stage, role, run.oneOff?.workspaceId, launch)
      return scopeStartWorkerParams.shape.prompt.safeParse(brief).success
    })
  )
}

/** Builds the brief a one-off stage agent starts with: the stage's task, the owner's request, and how to hand the stage over. */
export function oneOffStageBrief(
  run: BriefRun,
  stage: PipelineStage,
  role: StageSessionRole,
  memberKey?: string,
  launchOperationId?: string
): string {
  const goal = run.oneOff?.goal.trim()
  const launch = run.oneOff?.launchFence ? launchOperationId : undefined
  const advanceInput = JSON.stringify({
    runId: run.runId,
    stageId: stage.id,
    ...(launch ? { launch } : {}),
    handoffNote: 'What this stage produced, in a sentence or two.',
    ...(stage.gate.kind === 'evidence' && stage.gate.check === 'test-fails-now'
      ? {
          declaredTest: {
            memberKey: memberKey ?? 'the workspace member key',
            command: 'the command that runs only your failing test',
            testFilePath: 'its path from the workspace root',
            contents: 'the whole test file'
          }
        }
      : {})
  })
  const verdictInput = JSON.stringify({
    runId: run.runId,
    stageId: stage.id,
    ...(launch ? { launch } : {}),
    status: 'pass or fail',
    summary: 'What you found, in a sentence or two.',
    ...(run.oneOff?.workspaceId.startsWith('worktree:')
      ? { reviewedCommit: 'the full ID of the commit you reviewed' }
      : {})
  })
  const parts = [
    `You are running the ${stage.name} stage of the ${run.pipelineName} pipeline.`,
    stageInstructions(stage, role),
    goal ? `The owner wants:\n${goal}` : null,
    role === 'check' ? null : commitInstruction(stage),
    stage.gate.kind === 'reviewer' && role === 'check'
      ? `You are the reviewer. Record your verdict before handing the stage over:\nquirky plugin call quirky.pipelines stage_verdict --project ${JSON.stringify(run.projectKey)} --input '${verdictInput}' --json`
      : null,
    `When this stage is done, hand it over so the pipeline can check it and move on:\nquirky plugin call quirky.pipelines stage_advance --project ${JSON.stringify(run.projectKey)} --input '${advanceInput}' --json`
  ]
  return parts.filter((part): part is string => part !== null).join('\n\n')
}

function commitInstruction(stage: PipelineStage): string {
  const outputs = stage.outputs.map((output) => output.path)
  const what = outputs.length > 0 ? outputs.join(' and ') : 'your changes'
  return `In a Git worktree, commit ${what} before you hand the stage over: its check reads the committed work, and uncommitted files fail it. Commit nothing that was already uncommitted before you started.`
}

function awaitsReviewer(stage: PipelineStage, state: StageRunState): boolean {
  if (stage.gate.kind !== 'reviewer' || stage.rounds || state.attempts === 0) {
    return false
  }
  const lastCheck = state.gateResults.filter((result) => result.attempt === state.attempts)
  return lastCheck.length > 0 && lastCheck.every((result) => result.reason === 'missing_verdict')
}

/**
 * The agent a one-off run's current stage still needs: its worker when the stage has none yet, or
 * a reviewer once the work was handed over to a review gate without a verdict. Null otherwise.
 */
export function oneOffStageAgentRole(
  run: PipelineRunRecord,
  stage: PipelineStage
): StageSessionRole | null {
  const state = run.stages[stage.id]
  if (!state || (state.status !== 'open' && state.status !== 'in-round')) {
    return null
  }
  if (state.decisions.some((decision) => decision.state === 'pending')) {
    return null
  }
  if (awaitsReviewer(stage, state)) {
    const attempt = state.attempts + 1
    const started = state.sessions.some(
      (session) => session.role === 'check' && session.attempt === attempt
    )
    return started ? null : 'check'
  }
  return state.sessions.length === 0 ? stageRole(stage) : null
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
  const role = stage ? oneOffStageAgentRole(run, stage) : null
  if (!stage || !state || !role) {
    return { status: 'not-needed' }
  }
  const operationId = `stage_${sha256Hex(`${run.runId}:${stage.id}:${state.attempts}:${state.round}:${role}`).slice(0, 24)}`
  try {
    const launched = await engine.launchStageWorker(run.projectKey, {
      runId: run.runId,
      stageId: stage.id,
      memberKey,
      role,
      operationId,
      enabledAgents: ONE_OFF_STAGE_AGENTS,
      promptOverride: oneOffStageBrief(run, stage, role, memberKey, operationId)
    })
    return { status: launched.status === 'superseded' ? 'not-needed' : launched.status }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('Could not start the one-off stage agent', run.runId, stage.id, error)
    // an unanswered launch may have started an agent, whatever stopped this attempt.
    if (engine.hasUnresolvedLaunch(run.projectKey, run.runId, stage.id)) {
      return { status: 'unknown' }
    }
    if (REFUSED_BEFORE_START.some((prefix) => message.startsWith(prefix))) {
      return {
        status: 'refused',
        reason: `Claude could not start on ${stage.name}: ${refusalReason(message)} The run was stopped, so start it again once that is fixed.`
      }
    }
    return { status: 'unknown' }
  }
}
