import { z } from 'zod'
import { scopeStartWorkerParams, type ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { DefinitionLibrary } from '../library/definition-library'
import type { SuppliedResource, WorkerAttempt } from '../replay/run-evidence'
import {
  resolveStageCast,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from './cast-resolver'
import type { PipelineRunRecord, StageDecisionKind, StageSessionRole } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { fileStageDecision } from './stage-decision-filing'
import {
  decideStageLaunch,
  launchRound,
  STAGE_LAUNCH,
  stageLaunchIdentity,
  unresolvedStageLaunch,
  type StageLaunchIntent
} from './stage-launch-intent'

type LaunchDeps = {
  runs: PipelineRunStore
  library: DefinitionLibrary
  scope: WorkstreamsScopePort
  gates: GateExecutionPorts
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
}

export type StageLaunchResult =
  | { status: 'started'; sessionId: string }
  /** The agent started, but the stage had moved on, so the run does not name it. */
  | { status: 'superseded'; sessionId: string }
  | { status: 'decision-filed'; decisionId: string }

// the host refuses request input over 65,536 bytes of JSON; the other start fields need the rest.
const MAX_STAGE_BRIEF_BYTES = 60_000
export const stageBriefSchema = scopeStartWorkerParams.shape.prompt.refine(
  (brief) => Buffer.byteLength(JSON.stringify(brief)) <= MAX_STAGE_BRIEF_BYTES,
  `Too big: expected at most ${MAX_STAGE_BRIEF_BYTES} bytes of JSON`
)

type Started = Extract<
  Awaited<ReturnType<WorkstreamsScopePort['startWorker']>>,
  { status: 'started' }
>

export async function launchStageWorkerForRun(
  deps: LaunchDeps,
  projectKey: string,
  run: PipelineRunRecord,
  stage: PipelineStage,
  input: StageLaunchInput
): Promise<StageLaunchResult> {
  if (run.currentStageId !== stage.id || !run.lease) {
    throw new Error('stage_not_current')
  }
  const fetched = await deps.scope.get(projectKey, run.scopeId).catch((error: unknown) => {
    throw new Error(`scope_unreachable:${error instanceof Error ? error.message : String(error)}`)
  })
  if (!fetched.found || fetched.snapshot.lifecycleEpoch !== run.scopeEpoch) {
    throw new Error('stale_scope_epoch')
  }
  const member = fetched.snapshot.members.find((m) => m.memberKey === input.memberKey)
  const checkpoint =
    member && deps.runs.replay.keepsContent(projectKey)
      ? await scopeGateExecution(run, deps.gates).readWorkspaceState({
          projectKey,
          workspaceId: member.workspaceId,
          hostId: member.hostId
        })
      : null
  // starting an agent ends the run's earlier one, so never start one for a run that has moved.
  const latest = deps.runs.getRun(projectKey, run.runId)
  if (
    latest?.status !== 'running' ||
    latest.currentStageId !== stage.id ||
    latest.revision !== run.revision
  ) {
    throw new Error('stale_run_revision')
  }

  const open = unresolvedStageLaunch(deps.runs, run, stage.id)
  if (open && !open.intent) {
    throw new Error('stage_launch_held:unknown')
  }
  const unresolved = open?.intent
  // a check never reuses the author's unanswered launch, or the reverse.
  let intent: StageLaunchIntent | undefined =
    unresolved?.request.role === input.role && unresolved.request.memberKey === input.memberKey
      ? unresolved
      : undefined
  let attempt: WorkerAttempt | undefined
  if (!intent) {
    if (!member) {
      throw new Error('member_not_in_scope')
    }
    const prepared = await prepareStageLaunch(deps, projectKey, run, stage, input, member)
    if ('decisionId' in prepared) {
      return { status: 'decision-filed', decisionId: prepared.decisionId }
    }
    intent = prepared.intent
    attempt = { ...prepared.attempt, checkpoint }
  }

  const { operationId } = intent.request
  const settled = () => settledLaunchResult(deps.runs, projectKey, run.runId, stage.id, operationId)
  const already = settled()
  if (already) {
    return already
  }
  const stored = deps.runs.readEffect(projectKey, operationId, STAGE_LAUNCH)
  const decision = decideStageLaunch(stored, intent.identity)
  if (decision !== 'execute') {
    throw new Error(`stage_launch_held:${decision}`)
  }
  if (attempt) {
    // saved with the launch, so sending it again is still the same attempt.
    const attemptKey = deps.runs.replay.recordAttempt(run, stage, attempt, deps.nowIso())
    intent = { ...intent, attemptKey }
  }
  const mayHaveStarted = stored?.status === 'executing' || stored?.status === 'unknown'
  deps.runs.beginEffect(projectKey, operationId, STAGE_LAUNCH, intent)
  const settle = (status: 'failed' | 'unknown', code: string, reason: string) =>
    deps.runs.settleEffect(projectKey, {
      operationId,
      kind: STAGE_LAUNCH,
      status,
      result: { code, reason: reason.slice(0, 512) }
    })

  let started: Awaited<ReturnType<WorkstreamsScopePort['startWorker']>>
  try {
    started = await deps.scope.startWorker(projectKey, {
      ...intent.request,
      expectedMembershipRevision: run.membershipRevision,
      leaseId: run.lease.leaseId,
      token: run.lease.token
    })
  } catch (error) {
    settle('unknown', 'no_answer', error instanceof Error ? error.message : String(error))
    // a second send of this launch may have been answered while this one waited.
    const answered = settled()
    if (answered) {
      return answered
    }
    throw error
  }
  if (started.status !== 'started') {
    // a refusal says nothing about an earlier attempt that got no answer.
    settle(mayHaveStarted ? 'unknown' : 'failed', started.code, started.reason)
    const answered = settled()
    if (answered) {
      return answered
    }
    if (!mayHaveStarted && intent.attemptKey) {
      deps.runs.replay.recordRefusedLaunch(
        run,
        stage,
        { ...intent.request, round: launchRound(intent) },
        intent.attemptKey,
        started.code,
        deps.nowIso()
      )
    }
    throw new Error(`worker_start_refused:${started.code}: ${started.reason}`)
  }
  return bindStageSession(deps, projectKey, run.runId, stage, intent, started)
}

const settledLaunch = z.object({ sessionId: z.string() })

function settledLaunchResult(
  runs: PipelineRunStore,
  projectKey: string,
  runId: string,
  stageId: string,
  operationId: string
): StageLaunchResult | null {
  const stored = runs.readEffect(projectKey, operationId, STAGE_LAUNCH)
  if (stored?.status !== 'succeeded') {
    return null
  }
  const { sessionId } = settledLaunch.parse(stored.result)
  const sessions = runs.getRun(projectKey, runId)?.stages[stageId]?.sessions ?? []
  const bound = sessions.some((s) => s.sessionId === sessionId)
  return { status: bound ? 'started' : 'superseded', sessionId }
}

async function prepareStageLaunch(
  deps: LaunchDeps,
  projectKey: string,
  run: PipelineRunRecord,
  stage: PipelineStage,
  input: StageLaunchInput,
  member: ScopeMember
): Promise<
  { intent: StageLaunchIntent; attempt: Omit<WorkerAttempt, 'checkpoint'> } | { decisionId: string }
> {
  const stageState = run.stages[stage.id]!
  const {
    cast: roundCast,
    skill: stageSkill,
    continueSession
  } = stage.rounds?.mode === 'check-then-fix'
    ? stage.rounds[input.role === 'fix' ? 'fix' : 'check']
    : stage.rounds?.mode === 'single-agent'
      ? stage.rounds.agent
      : stage

  const cast = resolveStageCast({
    cast: roundCast,
    override: stageState.castOverrides.at(-1) ?? null,
    role: input.role,
    stageSkill,
    allowPromptOnly: stageState.allowPromptOnly,
    isRemoteMember: member.remote,
    authorFamilies: run.authorFamiliesByMember[member.memberKey] ?? [],
    enabledAgents: input.enabledAgents,
    tierOverrides: deps.library.getTierOverrides(projectKey),
    skillAvailability: input.skillAvailability
  })

  if (!cast.ok) {
    const kind: StageDecisionKind =
      cast.kind === 'missing-skill' ? 'missing-skill' : 'cast-fallback'
    const decisionId = await fileStageDecision(
      deps.runs,
      deps.scope,
      run,
      stage,
      kind,
      cast.kind === 'missing-skill'
        ? `Skill "${cast.skill}" is unavailable on this host.`
        : 'No enabled agent satisfied stage cast rules.',
      [],
      deps.nowIso()
    )
    return { decisionId }
  }

  // what judged the work this agent is about to change must not decide its hand-over.
  const opensRound =
    run.oneOff !== null &&
    input.role !== 'check' &&
    [...stageState.verdicts, ...stageState.gateResults].some(
      (entry) => entry.round === stageState.round
    )
  // checked before it is saved, so a request the boundary would reject is never held as unanswered.
  const sendable = scopeStartWorkerParams
    .omit({ leaseId: true, token: true })
    .extend({ prompt: stageBriefSchema })
  const parsed = sendable.safeParse({
    operationId: input.operationId,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    expectedMembershipRevision: run.membershipRevision,
    memberKey: member.memberKey,
    hostId: member.hostId,
    role: input.role,
    agent: cast.agent,
    model: cast.model,
    effort: cast.effort,
    skill: stageState.allowPromptOnly ? null : stageSkill,
    prompt: input.promptOverride ?? stage.prompt ?? `Execute stage ${stage.name}`,
    interactive: stage.interactive
  })
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    const reason = `The agent request is not valid. ${issues.join('; ')}`.slice(0, 512)
    // nothing was sent, so this launch is proven never to have started.
    deps.runs.beginEffect(projectKey, input.operationId, STAGE_LAUNCH, {
      v: 1,
      runId: run.runId,
      stageId: stage.id,
      attempts: stageState.attempts,
      round: stageState.round
    })
    deps.runs.settleEffect(projectKey, {
      operationId: input.operationId,
      kind: STAGE_LAUNCH,
      status: 'failed',
      result: { code: 'invalid_request', reason }
    })
    throw new Error(`worker_start_refused:invalid_request: ${reason}`)
  }
  const request = parsed.data
  const intent: StageLaunchIntent = {
    v: 1,
    identity: stageLaunchIdentity(request, {
      workspaceId: member.workspaceId,
      runId: run.runId,
      attempt: stageState.attempts + 1,
      leaseId: run.lease!.leaseId
    }),
    runId: run.runId,
    stageId: stage.id,
    attempts: stageState.attempts,
    round: stageState.round,
    opensRound,
    family: cast.family,
    castReason: cast.reason,
    relaunchOf: input.relaunchOf ?? null,
    request
  }
  return {
    intent,
    attempt: {
      operationId: request.operationId,
      member,
      round: launchRound(intent),
      role: input.role,
      cast,
      skill: request.skill ?? null,
      prompt: request.prompt,
      continueRequested: continueSession ?? stage.continueSession,
      relaunchOf: intent.relaunchOf,
      resources: input.resources ?? []
    }
  }
}

/** Binds the session and settles its receipt in one write, unless the stage has moved on. */
function bindStageSession(
  deps: LaunchDeps,
  projectKey: string,
  runId: string,
  stage: PipelineStage,
  intent: StageLaunchIntent,
  started: Started
): StageLaunchResult {
  const { memberKey, hostId, role, operationId, expectedEpoch } = intent.request
  const { sessionId } = started
  const settlement = (bound: 'bound' | 'superseded') => ({
    operationId,
    kind: STAGE_LAUNCH,
    status: 'succeeded' as const,
    result: { sessionId, workspaceId: intent.identity.workspaceId, hostId, bound }
  })
  for (let tries = 1; ; tries += 1) {
    const fresh = deps.runs.getRun(projectKey, runId)
    const state = fresh?.stages[stage.id]
    if (state?.sessions.some((s) => s.sessionId === sessionId)) {
      deps.runs.settleEffect(projectKey, settlement('bound'))
      return { status: 'started', sessionId }
    }
    if (
      !fresh ||
      !state ||
      fresh.status !== 'running' ||
      fresh.currentStageId !== stage.id ||
      fresh.scopeEpoch !== expectedEpoch ||
      state.attempts !== intent.attempts ||
      state.round !== intent.round
    ) {
      deps.runs.settleEffect(projectKey, settlement('superseded'))
      return { status: 'superseded', sessionId }
    }
    state.round = launchRound(intent)
    if (fresh.oneOff && role !== 'check' && state.declaredTest) {
      // an earlier agent chose this test, so it must not decide what this one makes.
      state.declaredTest = null
      state.lockedTest = null
    }
    state.sessions.push({
      sessionId,
      role,
      memberKey,
      hostId,
      surface: started.surface,
      agent: started.agent,
      model: started.model,
      family: intent.family,
      castReason: intent.castReason,
      round: stage.rounds ? state.round : null,
      attempt: state.attempts + 1,
      relaunchOf: intent.relaunchOf,
      taintedAsAuthor: false,
      startedAt: started.startedAt,
      endedAt: null,
      outcome: 'running',
      launchOperationId: operationId,
      attemptKey: intent.attemptKey
    })
    if (role === 'work' || role === 'fix') {
      if (!fresh.authorSessionIds.includes(sessionId)) {
        fresh.authorSessionIds.push(sessionId)
      }
      const famList = fresh.authorFamiliesByMember[memberKey] ?? []
      if (!famList.includes(intent.family)) {
        famList.push(intent.family)
        fresh.authorFamiliesByMember[memberKey] = famList
      }
    }
    const expectedRevision = fresh.revision
    fresh.revision += 1
    fresh.updatedAt = deps.nowIso()
    try {
      deps.runs.commitRun(fresh, expectedRevision, { settle: settlement('bound') })
      return { status: 'started', sessionId }
    } catch (error) {
      if (tries >= 3 || !(error instanceof Error) || error.message !== 'stale_run_revision') {
        throw error
      }
    }
  }
}
