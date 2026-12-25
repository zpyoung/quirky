import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { DefinitionLibrary } from '../library/definition-library'
import type { SuppliedResource } from '../replay/run-evidence'
import {
  resolveStageCast,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from './cast-resolver'
import type { PipelineRunRecord, StageDecisionKind, StageSessionRole } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { fileStageDecision } from './stage-decision-filing'

export async function launchStageWorkerForRun(
  deps: {
    runs: PipelineRunStore
    library: DefinitionLibrary
    scope: WorkstreamsScopePort
    gates: GateExecutionPorts
    nowIso: () => string
  },
  projectKey: string,
  run: PipelineRunRecord,
  stage: PipelineStage,
  input: {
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
): Promise<
  { status: 'started'; sessionId: string } | { status: 'decision-filed'; decisionId: string }
> {
  if (run.currentStageId !== stage.id || !run.lease) {
    throw new Error('stage_not_current')
  }
  const stageState = run.stages[stage.id]!
  const fetched = await deps.scope.get(projectKey, run.scopeId).catch((error: unknown) => {
    throw new Error(`scope_unreachable:${error instanceof Error ? error.message : String(error)}`)
  })
  if (!fetched.found || fetched.snapshot.lifecycleEpoch !== run.scopeEpoch) {
    throw new Error('stale_scope_epoch')
  }
  // starting an agent ends the run's earlier one, so never start one for a run that has moved.
  const latest = deps.runs.getRun(projectKey, run.runId)
  if (
    latest?.status !== 'running' ||
    latest.currentStageId !== stage.id ||
    latest.revision !== run.revision
  ) {
    throw new Error('stale_run_revision')
  }
  const member = fetched.snapshot.members.find((m) => m.memberKey === input.memberKey)
  if (!member) {
    throw new Error('member_not_in_scope')
  }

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
    return { status: 'decision-filed', decisionId }
  }

  const prompt = input.promptOverride ?? stage.prompt ?? `Execute stage ${stage.name}`
  const skill = stageState.allowPromptOnly ? null : stageSkill
  const expectedRevision = run.revision
  const { replay } = deps.runs
  // what judged the work this agent is about to change must not decide its hand-over.
  const revisesJudgedWork =
    run.oneOff !== null &&
    input.role !== 'check' &&
    [...stageState.verdicts, ...stageState.gateResults].some(
      (entry) => entry.round === stageState.round
    )
  const round = stageState.round + (revisesJudgedWork ? 1 : 0)
  const worker = {
    operationId: input.operationId,
    member,
    round,
    role: input.role,
    cast,
    skill,
    prompt,
    continueRequested: continueSession ?? stage.continueSession,
    relaunchOf: input.relaunchOf ?? null,
    checkpoint: replay.keepsContent(projectKey)
      ? await scopeGateExecution(run, deps.gates).readWorkspaceState({
          projectKey,
          workspaceId: member.workspaceId,
          hostId: member.hostId
        })
      : null,
    resources: input.resources ?? []
  }
  const attemptKey = replay.recordAttempt(run, stage, worker, deps.nowIso())
  const started = await deps.scope.startWorker(projectKey, {
    operationId: input.operationId,
    leaseId: run.lease.leaseId,
    token: run.lease.token,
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
    prompt,
    interactive: stage.interactive
  })
  if (started.status !== 'started') {
    replay.recordRefusedLaunch(run, stage, worker, attemptKey, started.code, deps.nowIso())
    throw new Error(`worker_start_refused:${started.code}: ${started.reason}`)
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
    attempt: freshStage.attempts + 1,
    relaunchOf: input.relaunchOf ?? null,
    taintedAsAuthor: false,
    startedAt: started.startedAt,
    endedAt: null,
    outcome: 'running',
    attemptKey
  })
  freshStage.round = round
  if (input.role !== 'check') {
    delete freshStage.latestFindings
  }
  if (fresh.oneOff && input.role !== 'check' && freshStage.declaredTest) {
    // an earlier agent chose this test, so it must not decide what this one makes.
    freshStage.declaredTest = null
    freshStage.lockedTest = null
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
