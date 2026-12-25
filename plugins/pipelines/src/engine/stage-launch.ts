import type { HandoffManifest } from '@quirky/plugin-sdk/handoff'
import type { ScopeMember, ScopeStartWorkerRequest } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageHandoff, stageSide, stageUsesHandoffs } from '../domain/stage-sides'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { DefinitionLibrary } from '../library/definition-library'
import type { SuppliedResource } from '../replay/run-evidence'
import { attemptKey as startKey } from '../replay/stage-records'
import {
  resolveStageCast,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from './cast-resolver'
import { HIDDEN_REPORT_ID, reportKey, savedReportId, startsReviewer } from './reviewer-report-id'
import type {
  PipelineRunRecord,
  StageDecisionKind,
  StageDecisionRecord,
  StageRunState,
  StageSessionBinding,
  StageSessionRole,
  StageStartRequest
} from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { fileStageDecision } from './stage-decision-filing'
import {
  createStageHandoff,
  handoffPausedBody,
  resolveStageHandoff,
  type StageHandoffSources
} from './stage-handoff'
import { undeliveredAnswers } from './stage-handoff-items'
import { sessionWithoutAnswer, START_ASK_LIMIT, unconfirmedStartBody } from './unconfirmed-start'

type StageLaunchDeps = {
  runs: PipelineRunStore
  library: DefinitionLibrary
  scope: WorkstreamsScopePort
  gates: GateExecutionPorts
  handoffs: StageHandoffSources
  nowIso: () => string
}

type StageLaunchInput = {
  memberKey: string
  role: StageSessionRole
  operationId: string
  enabledAgents: readonly EnabledAgentDescriptor[]
  skillAvailability?: SkillAvailabilityLookup | null
  promptOverride?: string
  relaunchOf?: string | null
  /** Inputs already in the prompt; recorded with the revision the worker was given. */
  resources?: readonly SuppliedResource[]
  /** The stage's last session is still open, so its handoff policy may leave it to go on. */
  canKeepSession?: boolean
}

export type StageLaunchResult =
  | { status: 'started'; sessionId: string }
  | { status: 'decision-filed'; decisionId: string }
  | { status: 'kept' }

export async function launchStageWorkerForRun(
  deps: StageLaunchDeps,
  projectKey: string,
  initial: PipelineRunRecord,
  stage: PipelineStage,
  input: StageLaunchInput
): Promise<StageLaunchResult> {
  if (initial.currentStageId !== stage.id || !initial.lease) {
    throw new Error('stage_not_current')
  }
  const fetched = await deps.scope.get(projectKey, initial.scopeId).catch((error: unknown) => {
    throw new Error(`scope_unreachable:${error instanceof Error ? error.message : String(error)}`)
  })
  if (!fetched.found || fetched.snapshot.lifecycleEpoch !== initial.scopeEpoch) {
    throw new Error('stale_scope_epoch')
  }
  // starting an agent ends the run's earlier one, so never start one for a run that has moved.
  let run = deps.runs.getRun(projectKey, initial.runId)
  if (
    run?.status !== 'running' ||
    run.currentStageId !== stage.id ||
    run.revision !== initial.revision ||
    !run.lease
  ) {
    throw new Error('stale_run_revision')
  }
  const { lease } = run
  const stageState = run.stages[stage.id]!
  const member = fetched.snapshot.members.find((m) => m.memberKey === input.memberKey)
  if (!member) {
    throw new Error('member_not_in_scope')
  }

  const usesHandoffs = stageUsesHandoffs(stage)
  const startId = startKey(run.runId, input.operationId)
  const { startingHandoff } = stageState
  // It may already have reached the agent, so it is repeated as it was saved.
  const asked =
    startingHandoff?.id === startId && startingHandoff.unanswered
      ? deps.runs.getStartRequest(projectKey, startId)
      : null
  const interrupted = asked && startingHandoff ? startingHandoff : null
  const steering = undeliveredAnswers(stageState, member.memberKey, input.role)
  const request = asked ?? (await prepareStart(deps, run, stage, member, input, startId, steering))
  if ('status' in request) {
    return request
  }
  const { manifest, text: prompt, cast, skill, checkpoint } = request
  const reportId = startsReviewer(stage, input.role)
    ? savedReportId(deps.runs, run, input.operationId, deps.nowIso())
    : null
  const reporting = reportId ? { reportKey: reportKey(reportId) } : {}
  const { replay } = deps.runs
  // what judged the work this agent is about to change must not decide its hand-over.
  const revisesJudgedWork =
    run.oneOff !== null && input.role !== 'check' && wasRoundJudged(stageState)
  const round = interrupted?.round ?? stageState.round + (revisesJudgedWork ? 1 : 0)
  const attempt = interrupted?.attempt ?? stageState.attempts + 1
  const worker = {
    operationId: input.operationId,
    member,
    attempt,
    round,
    role: input.role,
    cast,
    skill,
    prompt,
    continueRequested: stageSide(stage, input.role).continueSession ?? stage.continueSession,
    relaunchOf: input.relaunchOf ?? null,
    checkpoint,
    resources: [...(manifest ? approvedResources(manifest) : []), ...(input.resources ?? [])],
    ...(manifest ? { handoff: manifest } : {})
  }
  const start = !usesHandoffs
    ? null
    : interrupted
      ? { ...interrupted, asks: interrupted.asks + 1 }
      : {
          id: startId,
          role: input.role,
          relaunchOf: input.relaunchOf ?? null,
          attempt,
          round,
          steering: steering.map(({ decisionId }) => decisionId),
          ...reporting,
          unanswered: true as const,
          asks: 1,
          askedAt: deps.nowIso()
        }
  // an earlier agent chose this test, so it must not decide what this one makes.
  const dropsDeclaredTest = run.oneOff !== null && input.role !== 'check'
  if (start) {
    // Saved before the start: from here on, the session this replaces can't report a result.
    run = updateStage(deps, run, stage, (state) => {
      state.startingHandoff = start
      if (!interrupted) {
        state.round = round
        if (dropsDeclaredTest) {
          dropDeclaredTest(state)
        }
      }
    })
    if (!interrupted) {
      deps.runs.saveStartRequest(projectKey, start.id, request)
    }
  }
  const expectedRevision = run.revision
  const attemptKey = replay.recordAttempt(run, stage, worker, deps.nowIso())
  const answer = await askForWorker(deps, projectKey, {
    operationId: input.operationId,
    leaseId: lease.leaseId,
    token: lease.token,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    expectedMembershipRevision: run.membershipRevision,
    memberKey: member.memberKey,
    hostId: member.hostId,
    role: input.role,
    agent: cast.agent,
    model: cast.model,
    effort: cast.effort,
    skill,
    prompt: reportId ? prompt.replaceAll(HIDDEN_REPORT_ID, reportId) : prompt,
    interactive: stage.interactive
  })
  if (answer.status === 'refused' && !interrupted) {
    // an earlier ask may still have started one, so only a first refusal frees what was saved
    if (start) {
      releaseRefusedStart(deps, run, stage, start.id, stageState)
    }
    replay.recordRefusedLaunch(run, stage, worker, attemptKey, answer.code, deps.nowIso())
  }
  let started: Pick<
    StageSessionBinding,
    'sessionId' | 'surface' | 'agent' | 'model' | 'startedAt'
  > | null = null
  if (answer.status === 'started') {
    started = answer
  } else {
    if (!start || start.asks < START_ASK_LIMIT) {
      throw answer.error
    }
    started = sessionWithoutAnswer(stage, run.stages[stage.id]!, start, request)
    if (!started) {
      const body = unconfirmedStartBody(stage, answer.reason)
      return fileLaunchDecision(deps, run, stage, 'handoff-paused', body, ['start_not_confirmed'])
    }
  }

  const fresh = deps.runs.getRun(projectKey, run.runId)
  if (
    !fresh ||
    fresh.status !== 'running' ||
    fresh.revision !== expectedRevision ||
    fresh.currentStageId !== stage.id
  ) {
    throw new Error('stale_run_revision')
  }
  const freshStage = fresh.stages[stage.id]!
  const { ended = [] } = freshStage.startingHandoff ?? {}
  const end =
    answer.status === 'started'
      ? ended.find(({ sessionId }) => sessionId === started.sessionId)
      : ended.at(-1)
  delete freshStage.startingHandoff?.unanswered
  delete freshStage.startingHandoff?.ended
  freshStage.sessions.push({
    sessionId: started.sessionId,
    role: input.role,
    memberKey: member.memberKey,
    hostId: member.hostId,
    surface: started.surface,
    agent: started.agent,
    model: started.model,
    family: cast.family,
    castReason: cast.reason,
    round: stage.rounds ? round : null,
    attempt,
    relaunchOf: input.relaunchOf ?? null,
    taintedAsAuthor: false,
    startedAt: started.startedAt,
    endedAt: end?.at ?? null,
    outcome: end?.outcome ?? 'running',
    attemptKey,
    ...reporting,
    ...(start?.awaitsReview ? { awaitsReview: true } : {}),
    ...(start ? { handoff: { id: start.id, steering: start.steering } } : {})
  })
  if (usesHandoffs && input.relaunchOf) {
    freshStage.relaunches += 1
  }
  if (!start) {
    freshStage.round = round
    if (dropsDeclaredTest) {
      dropDeclaredTest(freshStage)
    }
  }
  if (input.role === 'work' || input.role === 'fix') {
    if (!fresh.authorSessionIds.includes(started.sessionId)) {
      fresh.authorSessionIds.push(started.sessionId)
    }
    const famList = fresh.authorFamiliesByMember[member.memberKey] ?? []
    if (!famList.includes(cast.family)) {
      famList.push(cast.family)
      fresh.authorFamiliesByMember[member.memberKey] = famList
    }
  }
  fresh.revision += 1
  fresh.updatedAt = deps.nowIso()
  deps.runs.commitRun(fresh, expectedRevision)
  return { status: 'started', sessionId: started.sessionId }
}

/** Without a reply, a session may have started, so that is an answer of its own. */
async function askForWorker(
  { scope }: StageLaunchDeps,
  projectKey: string,
  request: ScopeStartWorkerRequest
) {
  try {
    const answer = await scope.startWorker(projectKey, request)
    return answer.status === 'started'
      ? answer
      : {
          ...answer,
          error: new Error(`worker_start_refused:${answer.code}: ${answer.reason}`)
        }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { status: 'unknown' as const, reason, error }
  }
}

function dropDeclaredTest(state: StageRunState): void {
  if (state.declaredTest) {
    state.declaredTest = null
    state.lockedTest = null
  }
}

/** Reads the run again to save on: a session's end is recorded without raising the revision. */
function updateStage(
  { runs, nowIso }: StageLaunchDeps,
  { projectKey, runId, revision }: PipelineRunRecord,
  stage: PipelineStage,
  change: (state: StageRunState) => void
): PipelineRunRecord {
  const run = runs.getRun(projectKey, runId)
  const state = run?.stages[stage.id]
  if (!run || !state) {
    throw new Error('stale_run_revision')
  }
  change(state)
  run.revision = revision + 1
  run.updatedAt = nowIso()
  return runs.commitRun(run, revision)
}

function wasRoundJudged({ verdicts, gateResults, round }: StageRunState): boolean {
  return [...verdicts, ...gateResults].some((entry) => entry.round === round)
}

/** Takes back what a refused start changed, unless work was judged or a test declared meanwhile. */
function releaseRefusedStart(
  { runs }: StageLaunchDeps,
  { projectKey, runId }: PipelineRunRecord,
  stage: PipelineStage,
  startId: string,
  before: StageRunState
): void {
  const run = runs.getRun(projectKey, runId)
  const state = run?.stages[stage.id]
  if (!run || !state || state.startingHandoff?.id !== startId) {
    return
  }
  delete state.startingHandoff.unanswered
  delete state.startingHandoff.ended
  if (state.round === state.startingHandoff.round && !wasRoundJudged(state)) {
    state.round = before.round
  }
  if (before.declaredTest && !state.declaredTest) {
    state.declaredTest = before.declaredTest
    state.lockedTest = before.lockedTest
  }
  // The revision stays, because raising it would discard a check that is running.
  runs.commitRun(run, run.revision)
}

/** Asks only about a run that hasn't moved, so a card can't discard a check that has started. */
async function fileLaunchDecision(
  { runs, scope, nowIso }: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  kind: StageDecisionKind,
  body: string,
  degradedReasons: string[]
): Promise<StageLaunchResult> {
  if (runs.getRun(run.projectKey, run.runId)?.revision !== run.revision) {
    throw new Error('stale_run_revision')
  }
  const at = nowIso()
  return {
    status: 'decision-filed',
    decisionId: await fileStageDecision(runs, scope, run, stage, kind, body, degradedReasons, at)
  }
}

function stageInstructions(stage: PipelineStage, input: StageLaunchInput): string {
  const instructions = input.promptOverride ?? stage.prompt ?? `Execute stage ${stage.name}`
  return !startsReviewer(stage, input.role) || instructions.includes(HIDDEN_REPORT_ID)
    ? instructions
    : `${instructions}\n\nWhen you record your verdict with stage_verdict, add "handoffId":"${HIDDEN_REPORT_ID}" to its input.`
}

function readWorkspace(deps: StageLaunchDeps, run: PipelineRunRecord, member: ScopeMember) {
  return scopeGateExecution(run, deps.gates).readWorkspaceState({
    projectKey: run.projectKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId
  })
}

/** What a new start asks for, or why none is made. */
async function prepareStart(
  deps: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  member: ScopeMember,
  input: StageLaunchInput,
  startId: string,
  steering: readonly StageDecisionRecord[]
): Promise<StageStartRequest | StageLaunchResult> {
  const { cast: roundCast, skill: stageSkill } = stageSide(stage, input.role)
  const state = run.stages[stage.id]!
  if (
    stageUsesHandoffs(stage) &&
    input.relaunchOf &&
    state.relaunches >= stage.limits.relaunches + state.extraRelaunches
  ) {
    return fileLaunchDecision(
      deps,
      run,
      stage,
      'relaunches-exhausted',
      `The agent on ${stage.name} ended before handing it over, and has been replaced ${state.relaunches} time(s).`,
      []
    )
  }
  const handoff = await planHandoff(deps, run, stage, member, input, startId, steering)
  if (handoff && 'status' in handoff) {
    return handoff
  }
  const cast = resolveStageCast({
    cast: roundCast,
    override: state.castOverrides.at(-1) ?? null,
    role: input.role,
    stageSkill,
    allowPromptOnly: state.allowPromptOnly,
    isRemoteMember: member.remote,
    authorFamilies: run.authorFamiliesByMember[member.memberKey] ?? [],
    enabledAgents: input.enabledAgents,
    tierOverrides: deps.library.getTierOverrides(run.projectKey),
    skillAvailability: input.skillAvailability
  })
  if (!cast.ok) {
    const kind: StageDecisionKind =
      cast.kind === 'missing-skill' ? 'missing-skill' : 'cast-fallback'
    return fileLaunchDecision(
      deps,
      run,
      stage,
      kind,
      cast.kind === 'missing-skill'
        ? `Skill "${cast.skill}" is unavailable on this host.`
        : 'No enabled agent satisfied stage cast rules.',
      []
    )
  }
  const skill = state.allowPromptOnly ? null : stageSkill
  return handoff
    ? { ...handoff, cast, skill }
    : {
        text: stageInstructions(stage, input),
        cast,
        skill,
        checkpoint: deps.runs.replay.keepsContent(run.projectKey)
          ? await readWorkspace(deps, run, member)
          : null
      }
}

/** Null for a side without a handoff, which starts sessions as it always did. */
async function planHandoff(
  deps: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  member: ScopeMember,
  input: StageLaunchInput,
  id: string,
  steering: readonly StageDecisionRecord[]
): Promise<Omit<StageStartRequest, 'cast' | 'skill'> | StageLaunchResult | null> {
  const config = stageHandoff(stage, input.role)
  if (!config) {
    return null
  }
  const state = run.stages[stage.id]!
  const start = { run, stage, state, member, side: input.role, config }
  const resolution = await resolveStageHandoff(start, input.canKeepSession === true, deps.handoffs)
  if (resolution.status === 'ready' && resolution.effective === 'continue') {
    const { requested, reason } = resolution
    updateStage(deps, run, stage, (current) => {
      current.keptSession = { attempts: current.attempts, requested, reason }
    })
    return { status: 'kept' }
  }
  const workspace = await readWorkspace(deps, run, member)
  const handoff = await createStageHandoff(
    {
      ...start,
      id,
      resolution,
      instructions: stageInstructions(stage, input),
      steering,
      workspace,
      cost: deps.runs.history.getRunDetail(run.projectKey, run.runId)?.run.cost,
      nowMs: Date.parse(deps.nowIso())
    },
    deps.handoffs
  )
  if (handoff.status === 'ready') {
    return { manifest: handoff.manifest, text: handoff.text, checkpoint: workspace }
  }
  const [kind, body, reasons]: [StageDecisionKind, string, string[]] =
    handoff.reason === 'allowance_spent'
      ? ['attempts-exhausted', `Stage failed verification after ${state.attempts} attempt(s).`, []]
      : ['handoff-paused', handoffPausedBody(stage, config, handoff), [handoff.reason]]
  return fileLaunchDecision(deps, run, stage, kind, body, reasons)
}

function approvedResources({ inputs }: HandoffManifest): SuppliedResource[] {
  return inputs.flatMap(({ kind, source, digest }): SuppliedResource[] =>
    kind === 'resource' && source?.revision
      ? [
          {
            source: { provider: source.provider, id: source.id },
            role: 'approved-input',
            revision: source.revision,
            range: null,
            manifestDigest: digest,
            content: { state: 'held-by-provider', id: source.id, digest }
          }
        ]
      : []
  )
}
