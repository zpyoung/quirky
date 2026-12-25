import type { PipelineStage } from '../domain/pipeline-schema'
import type { EnabledAgentDescriptor } from '../engine/cast-resolver'
import type { PipelineEngine } from '../engine/pipeline-engine'
import type { PipelineRunRecord, StageRunState, StageSessionRole } from '../engine/run-state'
import type { PipelineRunStore } from '../engine/run-store'
import type { WorkstreamsScopePort } from '../engine/scope-port'
import { needsDeclaredTest } from '../gates/declared-test'
import { sha256Hex } from '../store/pipelines-db'

// the plugin host exposes no agent catalog, so stages get the same default agent as a workstream's coordinator.
const ONE_OFF_STAGE_AGENTS: readonly EnabledAgentDescriptor[] = [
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

const DECLARE_TEST_INSTRUCTION =
  'Declare your reproduction test in the hand-over: testCommand runs from the repository root in a clean checkout without installed dependencies, so include any install step, and testFile is the test file itself. Quirky runs the command and keeps a copy of the file.'

/** Builds the brief a one-off stage agent starts with: the stage's task, the owner's request, and how to hand the stage over. */
export function oneOffStageBrief(
  run: PipelineRunRecord,
  stage: PipelineStage,
  role: StageSessionRole
): string {
  const goal = run.oneOff?.goal.trim()
  const declaresTest = needsDeclaredTest(stage, run.stages[stage.id])
  const advanceInput = JSON.stringify({
    runId: run.runId,
    stageId: stage.id,
    handoffNote: 'What this stage produced, in a sentence or two.',
    ...(declaresTest
      ? {
          testCommand: 'The command that runs only the reproduction test.',
          testFile: 'path/from/the/repository/root'
        }
      : {})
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
    role === 'check' ? null : commitInstruction(stage),
    stage.gate.kind === 'reviewer' && role === 'check'
      ? `You are the reviewer. Record your verdict before handing the stage over:\nquirky plugin call quirky.pipelines stage_verdict --project ${JSON.stringify(run.projectKey)} --input '${verdictInput}' --json`
      : null,
    declaresTest ? DECLARE_TEST_INSTRUCTION : null,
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

/**
 * Starts the agent each running one-off run's current stage is waiting for, after an approval or
 * a hand-over moved it on. Runs from the background tick only, because starting the next agent
 * ends the earlier one, which may be the caller of a tool request.
 */
export async function startWaitingOneOffStageAgents(
  projectKey: string,
  deps: { runs: PipelineRunStore; engine: PipelineEngine; scope: WorkstreamsScopePort },
  deadline: number
): Promise<void> {
  for (const run of deps.runs.listActiveOneOffs(projectKey)) {
    if (Date.now() >= deadline) {
      return
    }
    const stage = run.definition.stages.find((candidate) => candidate.id === run.currentStageId)
    if (!stage || !oneOffStageAgentRole(run, stage)) {
      continue
    }
    const fetched = await deps.scope.get(projectKey, run.scopeId).catch((error: unknown) => {
      console.error('Could not read the one-off scope', run.runId, error)
      return null
    })
    const memberKey = fetched?.found ? fetched.snapshot.members[0]?.memberKey : undefined
    if (!memberKey) {
      continue
    }
    const launch = await launchOneOffStageAgent(deps.engine, run, memberKey)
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
