import type { PipelineStage } from '../domain/pipeline-schema'
import { authorSide, stageHandoff, stageUsesHandoffs } from '../domain/stage-sides'
import type { EnabledAgentDescriptor } from '../engine/cast-resolver'
import type { PipelineEngine } from '../engine/pipeline-engine'
import { currentBrokenProof } from '../engine/broken-proof'
import { stageBriefSchema } from '../engine/stage-brief-limit'
import { givesReportId, HIDDEN_REPORT_ID, startsReviewer } from '../engine/reviewer-report-id'
import type {
  BrokenProof,
  PipelineRunRecord,
  StageDecisionRecord,
  StageRunState,
  StageSessionRole
} from '../engine/run-state'
import { undeliveredAnswers } from '../engine/stage-handoff-items'
import { nextStageSession } from '../engine/stage-handoff-rule'
import {
  answersForAnotherAgent,
  asksForAuthor,
  currentCheck,
  sendsBack
} from '../engine/stage-owner-answers'
import { latestTest, lockedTestNote, needsDeclaredTest } from '../gates/declared-test'
import { attemptKey } from '../replay/stage-records'
import { sha256Hex } from '../store/pipelines-db'

// the plugin host exposes no agent catalog, so stages get the same default agent as a workstream's coordinator.
export const ONE_OFF_STAGE_AGENTS: readonly EnabledAgentDescriptor[] = [
  { agent: 'claude', defaultModel: null, isStructuredNativeChat: true }
]

const REVIEW_FINDINGS_MAX = 8000

function stageRole(stage: PipelineStage): StageSessionRole {
  return stage.rounds?.mode === 'check-then-fix' ? 'check' : 'work'
}

function stageInstructions(stage: PipelineStage, role: StageSessionRole): string {
  if (role === 'check' && stage.rounds?.mode !== 'check-then-fix') {
    const outputs = stage.outputs.map((output) => output.path).join(', ')
    return [
      `Another agent did this stage's work${outputs ? ` and wrote ${outputs}` : ''}. Its task was: ${stage.rounds?.agent.prompt ?? stage.prompt ?? stage.name}`,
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

type BriefRun = Pick<PipelineRunRecord, 'runId' | 'projectKey' | 'pipelineName'> &
  Partial<Pick<PipelineRunRecord, 'stages' | 'definition'>> & {
    oneOff?: Pick<
      NonNullable<PipelineRunRecord['oneOff']>,
      'goal' | 'workspaceId' | 'launchFence'
    > | null
  }

/** Whether every brief this run could send stays within what an agent start accepts. */
export function oneOffBriefsFit(run: BriefRun, stages: readonly PipelineStage[]): boolean {
  // as long as real IDs, which aren't known before the run is.
  const ids = {
    memberKey: null,
    launch: `stage_${'0'.repeat(24)}`,
    handoffId: `att_${'0'.repeat(32)}`
  }
  return stages.every((stage) =>
    (['work', 'check', 'fix'] as const).every(
      (role) => stageBriefSchema.safeParse(oneOffStageBrief(run, stage, role, ids)).success
    )
  )
}

const DECLARE_TEST_INSTRUCTION =
  'Declare your reproduction test in the hand-over: testCommand runs from the repository root in a clean checkout without installed dependencies, so include any install step, and testFile is the test file itself. Quirky runs the command and keeps a copy of the file.'

/** Names the test the fix is held to or, for an agent that declares one, the last one declared. */
function reproductionTestNote(
  { definition, stages }: BriefRun,
  stage: PipelineStage,
  declaresTest: boolean
): string | null {
  if (!definition || !stages) {
    return null
  }
  const test = latestTest(
    { definition, stages },
    stage,
    declaresTest ? 'declaredTest' : 'lockedTest'
  )
  if (!test) {
    return null
  }
  return declaresTest
    ? `An earlier agent declared the test ${test.testFilePath}, run with:\n${test.command}\nDeclare it again if it still shows the bug, or declare a better one.`
    : lockedTestNote(test)
}

/** A side of a stage that uses handoffs is told each answer once, even if it has no handoff itself. */
function answersToPassOn(
  stage: PipelineStage,
  state: StageRunState,
  memberKey: string | null,
  role: StageSessionRole
): StageDecisionRecord[] {
  return stageUsesHandoffs(stage)
    ? undeliveredAnswers(state, memberKey, role)
    : [state.decisions.findLast(({ reply }) => reply) ?? state.decisions.at(-1) ?? []].flat()
}

/** Why the stage is being worked on again: the reviewer's findings, a failed check, or the owner's answer. */
function revisionContext(
  state: StageRunState,
  role: StageSessionRole,
  answers: readonly StageDecisionRecord[]
): string | null {
  const parts: string[] = []
  const replies = answers.flatMap(({ reply }) => reply ?? [])
  if (isRevision(state, role)) {
    parts.push(
      'An earlier agent already worked on this stage. Change what it made instead of starting over.'
    )
    const verdict = state.verdicts.at(-1)
    const check = state.gateResults.at(-1)
    const broken = currentBrokenProof(state)
    const isUnconfirmed = ({ reason }: BrokenProof) => reason === 'proof_unconfirmed'
    for (const [title, proofs] of [
      ['It broke what earlier stages had checked:', broken.filter((it) => !isUnconfirmed(it))],
      ['What earlier stages had checked could not be confirmed:', broken.filter(isUnconfirmed)]
    ] as const) {
      if (proofs.length > 0) {
        parts.push(
          [title, ...proofs.map(({ stageId, diagnostic }) => `${stageId}: ${diagnostic}`)].join(
            '\n'
          )
        )
      }
    }
    if (verdict?.status === 'fail') {
      const findings = verdict.findingKeys.map((finding) => `- ${finding}`)
      parts.push(
        `A reviewer rejected that work:\n${[verdict.summary, ...findings].join('\n').slice(0, REVIEW_FINDINGS_MAX)}`
      )
    } else if (check && check.outcome !== 'verified' && check.reason !== 'missing_verdict') {
      const result = check.outcome === 'failed' ? 'failed' : 'could not finish'
      parts.push(`Its last check ${result}:\n${check.diagnostic}`)
    }
    if (replies.length === 0 && answers.at(-1)?.optionId === 'send-back') {
      parts.push(
        'The owner sent it back without saying why, so look for what falls short of the request.'
      )
    }
  }
  if (replies.length > 0) {
    parts.push(
      `The owner's latest answer${replies.length > 1 ? 's' : ''} about this stage:\n${replies.join('\n\n')}`
    )
  }
  return parts.length > 0 ? parts.join('\n\n') : null
}

/**
 * Builds the brief a one-off stage agent starts with: the stage's task, the owner's request, and how
 * to hand the stage over. A handoff adds the request itself, and its ID marks what the agent reports.
 * A reviewer is always given an ID, which takes the place of the handoff's.
 */
export function oneOffStageBrief(
  run: BriefRun,
  stage: PipelineStage,
  role: StageSessionRole,
  { memberKey, ...ids }: { memberKey: string | null; launch: string; handoffId: string }
): string {
  const usesHandoffs = stageUsesHandoffs(stage)
  // before a run exists its handoff can't be measured, so the request stands in for it.
  const isCarried = run.stages !== undefined && stageHandoff(stage, role) !== undefined
  const goal = isCarried ? null : run.oneOff?.goal.trim()
  const launch = run.oneOff?.launchFence ? ids.launch : undefined
  const reportId = givesReportId(run, stage, role) ? HIDDEN_REPORT_ID : undefined
  const state = run.stages?.[stage.id]
  const declaresTest = needsDeclaredTest(stage, state)
  const isReviewer = startsReviewer(stage, role)
  const advanceInput = JSON.stringify({
    runId: run.runId,
    stageId: stage.id,
    launch,
    handoffId: usesHandoffs ? (reportId ?? ids.handoffId) : undefined,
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
    launch,
    handoffId: reportId,
    status: 'pass or fail',
    summary: 'What you found, in a sentence or two.',
    ...(run.oneOff?.workspaceId.startsWith('worktree:')
      ? {
          reviewedCommit:
            'the full ID of the commit you reviewed; leave this out if the folder is not a Git worktree'
        }
      : {})
  })
  const before = [
    `You are running the ${stage.name} stage of the ${run.pipelineName} pipeline.`,
    stageInstructions(stage, role),
    goal ? `The owner wants:\n${goal}` : null
  ]
  const after = [
    role === 'check' ? null : commitInstruction(stage),
    isReviewer
      ? `You are the reviewer. Record your verdict before handing the stage over:\nquirky plugin call quirky.pipelines stage_verdict --project ${JSON.stringify(run.projectKey)} --input '${verdictInput}' --json`
      : null,
    declaresTest ? DECLARE_TEST_INSTRUCTION : null,
    `When this stage is done, hand it over so the pipeline can check it and move on:\nquirky plugin call quirky.pipelines stage_advance --project ${JSON.stringify(run.projectKey)} --input '${advanceInput}' --json`
  ]
  // a handoff carries what its policy lets this agent know of earlier work.
  let history = isCarried
    ? ''
    : joinParts([
        reproductionTestNote(run, stage, declaresTest),
        state ? revisionContext(state, role, answersToPassOn(stage, state, memberKey, role)) : null
      ])
  // what happened so far gives way first, so a long review can't stop the next agent from starting.
  while (
    history &&
    !stageBriefSchema.safeParse(joinParts([...before, history, ...after])).success
  ) {
    history = history.slice(0, Math.floor(history.length * 0.9))
  }
  return joinParts([...before, history, ...after])
}

function joinParts(parts: readonly (string | null)[]): string {
  return parts.filter(Boolean).join('\n\n')
}

function commitInstruction(stage: PipelineStage): string {
  const outputs = stage.outputs.map((output) => output.path)
  const what = outputs.length > 0 ? outputs.join(' and ') : 'your changes'
  return `In a Git worktree, commit ${what} before you hand the stage over: its check reads the committed work, and uncommitted files fail it. Commit nothing that was already uncommitted before you started.`
}

function awaitsReviewer(stage: PipelineStage, state: StageRunState): boolean {
  if (stage.gate.kind !== 'reviewer' || currentCheck(state)?.reason !== 'missing_verdict') {
    return false
  }
  const last = state.sessions.at(-1)
  return last?.role !== 'check' || last.attempt !== state.attempts + 1
}

function asksForRevision(state: StageRunState): boolean {
  return answersForAnotherAgent(state).some(
    (decision) =>
      decision.optionId === 'more-rounds' ||
      (asksForAuthor(state, decision) &&
        // a bare Send back leaves the stage to its own agent, which is still open unless a reviewer replaced it.
        (!sendsBack(decision) ||
          decision.reply !== undefined ||
          state.sessions.at(-1)?.role === 'check'))
  )
}

function isRevision(state: StageRunState, role: StageSessionRole): boolean {
  return role !== 'check' && state.sessions.length > 0
}

/**
 * The agent a one-off run's current stage still needs: its first one, a reviewer once the work was
 * handed over to a review gate without a verdict, or one to revise work that the reviewer rejected
 * or the owner sent back. Null otherwise.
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
  if (stageUsesHandoffs(stage)) {
    const next = nextStageSession(run, stage)?.side
    return next ?? (state.sessions.length === 0 ? stageRole(stage) : null)
  }
  if (currentCheck(state)?.reason === 'reviewer_rejected' || asksForRevision(state)) {
    return authorSide(stage)
  }
  if (awaitsReviewer(stage, state)) {
    return 'check'
  }
  return state.sessions.length > 0 ? null : stageRole(stage)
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
  // the owner can send a stage back twice in one attempt and round.
  const revision = isRevision(state, role) ? `:${state.sessions.length}` : ''
  const next = stageUsesHandoffs(stage) ? nextStageSession(run, stage) : null
  // With handoffs, the same start has the same ID until its session is recorded or it is given up.
  const again = state.abandonedStarts ? `:${state.abandonedStarts}` : ''
  const start = stageUsesHandoffs(stage)
    ? `handoff:${state.sessions.length}:${role}${again}`
    : `${state.attempts}:${state.round}:${role}${revision}`
  const operationId = `stage_${sha256Hex(`${run.runId}:${stage.id}:${start}`).slice(0, 24)}`
  try {
    const launched = await engine.launchStageWorker(run.projectKey, {
      runId: run.runId,
      stageId: stage.id,
      memberKey,
      role,
      operationId,
      enabledAgents: ONE_OFF_STAGE_AGENTS,
      promptOverride: oneOffStageBrief(run, stage, role, {
        memberKey,
        launch: operationId,
        handoffId: attemptKey(run.runId, operationId)
      }),
      relaunchOf: next?.relaunchOf,
      canKeepSession: next?.canKeep
    })
    const isNotNeeded = launched.status === 'superseded' || launched.status === 'kept'
    return { status: isNotNeeded ? 'not-needed' : launched.status }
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
