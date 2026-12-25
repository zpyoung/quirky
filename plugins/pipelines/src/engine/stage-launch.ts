import type { PipelineStage } from '../domain/pipeline-schema'
import type { DefinitionLibrary } from '../library/definition-library'
import {
  resolveStageCast,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from './cast-resolver'
import type { PipelineRunRecord, StageDecisionKind, StageSessionRole } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { fileStageDecision } from './stage-transitions'

export async function launchStageWorkerForRun(
  deps: {
    runs: PipelineRunStore
    library: DefinitionLibrary
    scope: WorkstreamsScopePort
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
  const member = fetched.snapshot.members.find((m) => m.memberKey === input.memberKey)
  if (!member) {
    throw new Error('member_not_in_scope')
  }

  const roundCast =
    stage.rounds?.mode === 'check-then-fix'
      ? input.role === 'fix'
        ? stage.rounds.fix.cast
        : stage.rounds.check.cast
      : stage.rounds?.mode === 'single-agent'
        ? stage.rounds.agent.cast
        : stage.cast
  const stageSkill =
    stage.rounds?.mode === 'check-then-fix'
      ? input.role === 'fix'
        ? stage.rounds.fix.skill
        : stage.rounds.check.skill
      : stage.rounds?.mode === 'single-agent'
        ? stage.rounds.agent.skill
        : stage.skill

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
  const expectedRevision = run.revision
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
    skill: stageState.allowPromptOnly ? null : stageSkill,
    prompt,
    interactive: stage.interactive
  })
  if (started.status !== 'started') {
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
    round: stage.rounds ? freshStage.round : null,
    attempt: freshStage.attempts + 1,
    relaunchOf: input.relaunchOf ?? null,
    taintedAsAuthor: false,
    startedAt: started.startedAt,
    endedAt: null,
    outcome: 'running'
  })
  const { round } = freshStage
  if (
    fresh.oneOff &&
    input.role !== 'check' &&
    [...freshStage.verdicts, ...freshStage.gateResults].some((entry) => entry.round === round)
  ) {
    // those judged the work this agent is about to change, so they must not decide its hand-over.
    freshStage.round += 1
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
