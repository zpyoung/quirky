import { buildStageBrief } from '../../shared/fork-workstreams/pipeline-stage-brief'
import {
  effectiveRelaunches,
  effectiveRoundCap
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  CastOverride,
  PipelineRun,
  PipelineStage,
  StageLaunchResult,
  StageRoundRecord,
  StageRunState,
  StageSessionBinding,
  StageSessionRole,
  WorkstreamStageLaunchParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  assertOrchestrator,
  collectMemberFingerprints,
  emitSignal,
  fileRelaunchesExhausted,
  fileRoundCapDecision,
  readHeadsForMembers,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  roundStartKey,
  type PipelineRuntimeContext
} from './pipeline-context'
import { isLocalHostId } from './pipeline-git-readers'
import {
  fileCastOrSkillFailureDecision,
  resolveLaunchMember,
  resolveStageCast
} from './pipeline-member-selection'
import { passAndAdvanceStage } from './pipeline-open-ops'
import {
  findContinueSessionCandidate,
  findUnfinishedEndedBinding,
  findUnsettledStageDecision,
  resolveStageInputsContext,
  type PipelineCaller
} from './pipeline-stage-helpers'
import { authorFamilies } from './workstream-authorship'
import { workstreamError } from './workstream-escalation-port'

function planRoundAndRelaunch(args: {
  workstream: Workstream
  run: PipelineRun
  stage: PipelineStage
  state: StageRunState
  role: StageSessionRole
  memberKey: string | null
  explicitRelaunch: boolean
}) {
  const { workstream, run, stage, state, role, memberKey, explicitRelaunch } = args
  const currentRound = stage.rounds ? Math.max(1, state.round) : null
  const roundCapDecisionOpen = Boolean(
    findUnsettledStageDecision(workstream, run.id, stage.id, 'round-cap')
  )
  const buildPlan = (
    targetRound: number | null,
    unfinished: StageSessionBinding | null,
    roundCapExceeded: boolean,
    hasFailVerdictInRound: boolean
  ) => {
    const isRelaunch = explicitRelaunch || unfinished !== null
    return {
      targetRound,
      isRelaunch,
      relaunchOfSessionId: unfinished?.sessionId ?? null,
      relaunchBudgetExhausted: isRelaunch && state.relaunches >= effectiveRelaunches(stage, state),
      roundCapExceeded,
      hasFailVerdictInRound,
      roundCapDecisionOpen
    }
  }

  if (!stage.rounds) {
    return buildPlan(null, findUnfinishedEndedBinding(state, role, null, memberKey), false, false)
  }

  const cap = effectiveRoundCap(stage, state)
  const roundNow = currentRound ?? 1
  const verdictKey = memberKey ?? '_home_'
  if (stage.rounds.mode === 'check-then-fix') {
    if (role === 'fix') {
      const hasFail = state.verdicts.some(
        (v) =>
          v.round === roundNow &&
          v.status === 'fail' &&
          (memberKey === null || v.memberKey === verdictKey)
      )
      return buildPlan(
        roundNow,
        findUnfinishedEndedBinding(state, 'fix', roundNow, memberKey),
        roundNow > cap,
        hasFail
      )
    }
    const unfinished = findUnfinishedEndedBinding(state, 'check', roundNow, memberKey)
    const isRelaunch = explicitRelaunch || unfinished !== null
    const alreadyHasVerdict = state.verdicts.some(
      (v) => v.round === roundNow && v.memberKey === verdictKey
    )
    const targetRound = isRelaunch ? roundNow : alreadyHasVerdict ? roundNow + 1 : roundNow
    return buildPlan(targetRound, unfinished, targetRound > cap, false)
  }

  const unfinished = findUnfinishedEndedBinding(state, 'work', roundNow, memberKey)
  const isRelaunch = explicitRelaunch || unfinished !== null
  const roundAlreadyStarted =
    state.rounds.some((record) => record.round === roundNow) ||
    state.sessions.some(
      (s) => s.role === 'work' && s.round === roundNow && s.memberKey === memberKey
    )
  const targetRound = isRelaunch ? roundNow : roundAlreadyStarted ? roundNow + 1 : roundNow
  return buildPlan(targetRound, unfinished, targetRound > cap, false)
}

export async function launchSession(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: Omit<WorkstreamStageLaunchParams, 'id'>,
  caller: PipelineCaller
): Promise<StageLaunchResult> {
  if (caller.agentSessionId === null) {
    throw workstreamError(
      'caller_not_allowed',
      'Only the verified orchestrator can launch stage sessions.'
    )
  }
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  assertOrchestrator(workstream, caller)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)

  const member = resolveLaunchMember(workstream, params.memberWorkspaceKey, params.memberHostId)
  if (member && ctx.deps.gateRunner.lease.isHeld(member.workspaceKey)) {
    throw workstreamError(
      'member_gate_running',
      `Cannot launch session while a gate check runs on ${member.workspaceKey}.`
    )
  }

  const role = params.role
  const memberKey = member?.workspaceKey ?? null
  const roundPlan = planRoundAndRelaunch({
    workstream,
    run,
    stage,
    state,
    role,
    memberKey,
    explicitRelaunch: params.relaunch === true
  })

  if (roundPlan.relaunchBudgetExhausted) {
    await fileRelaunchesExhausted(ctx, workstream, run, stage, state, memberKey)
    throw workstreamError(
      'relaunches_exhausted',
      `${stage.name} has exhausted its ${effectiveRelaunches(stage, state)} allowed relaunches.`
    )
  }
  if (roundPlan.roundCapExceeded) {
    throw workstreamError(
      'round_cap_reached',
      `${stage.name} has reached its round cap (${effectiveRoundCap(stage, state)}).`
    )
  }
  if (
    stage.rounds?.mode === 'check-then-fix' &&
    role === 'fix' &&
    !roundPlan.hasFailVerdictInRound
  ) {
    throw workstreamError(
      'round_check_required',
      'Cannot launch fix until a check fail verdict is recorded in the current round.'
    )
  }
  if (roundPlan.roundCapDecisionOpen && role === 'fix') {
    throw workstreamError(
      'round_check_required',
      'Cannot launch fix while a round-cap decision is open.'
    )
  }
  // State check after round-cap/round-check guards so SC-4 returns round errors even when waiting-on-you.
  if (state.status !== 'open' && state.status !== 'in-round') {
    throw workstreamError(
      'stage_not_open',
      `Stage "${stage.id}" is ${state.status}, not open for session launches.`
    )
  }

  const reviewMembers = member ? [member] : workstream.members
  const reviewMemberKeys = reviewMembers.map((m) => m.workspaceKey)

  // No-progress (unchanged tree fingerprint) check at the start of round > 1
  if (
    stage.rounds?.stopOnNoProgress &&
    roundPlan.targetRound !== null &&
    roundPlan.targetRound > 1 &&
    !roundPlan.isRelaunch &&
    ((stage.rounds.mode === 'check-then-fix' && role === 'check') ||
      (stage.rounds.mode === 'single-agent' && role === 'work'))
  ) {
    const prevRound = state.rounds.find((record) => record.round === roundPlan.targetRound! - 1)
    if (prevRound) {
      const currentFingerprints = await collectMemberFingerprints(ctx, workstream, reviewMembers)
      const checkedKeys = Object.keys(currentFingerprints)
      const unchanged =
        checkedKeys.length > 0 &&
        checkedKeys.every(
          (key) =>
            prevRound.treeFingerprintByMember[key] !== undefined &&
            prevRound.treeFingerprintByMember[key] === currentFingerprints[key]
        )
      if (unchanged) {
        emitSignal(
          ctx,
          workstreamId,
          'stage-rounds-ended',
          `${stage.id}:${roundPlan.targetRound - 1}`,
          `${stage.name} rounds ended (no-progress: tree unchanged since round ${roundPlan.targetRound - 1})`,
          false
        )
        if (stage.gate.kind === 'orchestrator') {
          await passAndAdvanceStage(ctx, workstreamId, stage.id, 'gate')
          throw workstreamError(
            'round_cap_reached',
            `${stage.name} ended due to no-progress and advanced.`
          )
        }
        await fileRoundCapDecision(
          ctx,
          workstream,
          run,
          stage,
          state,
          roundPlan.targetRound - 1,
          reviewMemberKeys,
          'no-progress'
        )
        throw workstreamError(
          'round_cap_reached',
          `${stage.name} stopped early due to no-progress.`
        )
      }
    }
  }

  const roundSide =
    stage.rounds?.mode === 'check-then-fix'
      ? role === 'check'
        ? stage.rounds.check
        : stage.rounds.fix
      : stage.rounds?.mode === 'single-agent'
        ? stage.rounds.agent
        : undefined
  const cast = roundSide?.cast ?? stage.cast
  const stageSkill = roundSide?.skill ?? stage.skill
  const stagePrompt = roundSide?.prompt ?? stage.prompt
  const override: CastOverride | null = state.castOverrides[role] ?? null
  const isRemoteMember = member !== null && !isLocalHostId(member.hostId, workstream.ownerHostId)
  const localMemberWorkspace =
    member && !isRemoteMember ? await ctx.deps.resolveLocalWorkspace(member.workspaceKey) : null
  const memberPath = localMemberWorkspace?.path ?? null

  const castResult = await resolveStageCast(ctx, {
    workstream,
    cast,
    override,
    role,
    stageSkill,
    allowPromptOnly: state.allowPromptOnly,
    isRemoteMember,
    memberPath,
    authorFamilies: authorFamilies(workstream, reviewMemberKeys)
  })

  if (!castResult.ok) {
    const signalSummary =
      castResult.kind === 'missing-skill'
        ? `Could not launch ${stage.name} (${role}): missing skill ${castResult.skill}`
        : `Could not launch ${stage.name} (${role}): no agent fits cast rule`
    const decision = await fileCastOrSkillFailureDecision(ctx, {
      workstreamId,
      runId: run.id,
      stage,
      state,
      role,
      round: roundPlan.targetRound,
      stageSkill,
      memberKeys: reviewMemberKeys,
      castFailure: castResult,
      signalSummary
    })
    return {
      ok: false,
      reason: castResult.kind === 'missing-skill' ? 'missing-skill' : 'no-agent-fits',
      workstream: ctx.deps.workstreams.get(workstreamId).workstream,
      decision
    }
  }

  const inputsCtx = resolveStageInputsContext(run, stage)
  const brief = buildStageBrief({
    workstreamName: workstream.name,
    stage,
    role,
    round: roundPlan.targetRound,
    skillPointer: state.allowPromptOnly ? null : stageSkill,
    prompt: stagePrompt,
    resolvedInputs: inputsCtx.resolvedInputs,
    missingInputs: inputsCtx.missingInputs,
    previousHandoff: inputsCtx.previousHandoff,
    extraBrief: params.brief
  })

  // Check continueSession eligibility (only when not relaunching a dead session)
  let continuedCandidate: StageSessionBinding | null = null
  if (!roundPlan.isRelaunch && !isRemoteMember && castResult.surface === 'chat') {
    const candidate = findContinueSessionCandidate({
      run,
      stage,
      stageState: state,
      role,
      memberKey,
      ownerHostId: workstream.ownerHostId,
      agent: castResult.agent,
      model: castResult.model
    })
    if (candidate && (await ctx.deps.isSessionAlive(candidate.sessionId))) {
      const turnResult = await ctx.deps.sendTurn(candidate.sessionId, brief)
      if (turnResult.ok) {
        continuedCandidate = candidate
      }
    }
  }

  const launchedSessionId = continuedCandidate
    ? continuedCandidate.sessionId
    : (
        await ctx.deps.launchWorker({
          workstream,
          stage,
          role,
          member,
          memberPath,
          surface: castResult.surface,
          agent: castResult.agent,
          model: castResult.model,
          effort: castResult.effort,
          brief,
          readOnly: role === 'check',
          interactive: false,
          additionalDirectories: []
        })
      ).sessionId

  let newBinding!: StageSessionBinding
  let updated!: Workstream
  try {
    const fingerprints =
      roundPlan.targetRound !== null
        ? await collectMemberFingerprints(ctx, workstream, reviewMembers)
        : {}
    const memberHeads =
      roundPlan.targetRound !== null || role === 'check'
        ? await readHeadsForMembers(ctx, workstream, reviewMembers)
        : {}
    const at = new Date(ctx.now()).toISOString()
    newBinding = {
      sessionId: launchedSessionId,
      role,
      memberKey,
      hostId: member?.hostId ?? workstream.ownerHostId,
      surface: castResult.surface,
      agent: castResult.agent,
      model: castResult.model,
      family: castResult.family,
      castReason: castResult.reason,
      round: roundPlan.targetRound,
      relaunchOf: roundPlan.relaunchOfSessionId,
      taintedAsAuthor: false,
      startedAt: at,
      endedAt: null
    }

    let createdRoundRecord = false
    updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      if (!draftRun || draftRun.id !== run.id) {
        throw workstreamError('pipeline_not_active', 'Pipeline changed during launch.')
      }
      const draftStageState = draftRun.stages[stage.id]
      if (!draftStageState) {
        throw workstreamError('stage_not_found', `Stage "${stage.id}" not found.`)
      }
      if (
        draftRun.status !== 'running' ||
        draftRun.currentStageId !== stage.id ||
        (draftStageState.status !== 'open' && draftStageState.status !== 'in-round')
      ) {
        throw workstreamError(
          'stage_not_open',
          `Stage "${stage.id}" is no longer open for session launches.`
        )
      }

      if (continuedCandidate) {
        for (const s of Object.values(draftRun.stages)) {
          for (const b of s.sessions) {
            if (b.sessionId === continuedCandidate.sessionId && b.endedAt === null) {
              b.endedAt = at
            }
          }
        }
      }

      delete draftStageState.castOverrides[role]
      if (roundPlan.isRelaunch) {
        draftStageState.relaunches += 1
      }
      if (roundPlan.targetRound !== null) {
        draftStageState.round = roundPlan.targetRound
        draftStageState.status = 'in-round'
        let roundRecord: StageRoundRecord | undefined = draftStageState.rounds.find(
          (r) => r.round === roundPlan.targetRound
        )
        if (!roundRecord) {
          createdRoundRecord = true
          roundRecord = {
            round: roundPlan.targetRound,
            startedAt: at,
            treeFingerprintByMember: fingerprints,
            findingsSignature: null,
            sessionIds: []
          }
          draftStageState.rounds.push(roundRecord)
        }
        roundRecord.sessionIds.push(launchedSessionId)
      }
      draftStageState.sessions.push(newBinding)
      draftRun.updatedAt = at
    })
    if (roundPlan.targetRound !== null && createdRoundRecord) {
      const key = roundStartKey(run.id, stage.id, roundPlan.targetRound)
      const existing = ctx.roundStartHeadByRoundKey.get(key)
      ctx.roundStartHeadByRoundKey.set(key, { ...memberHeads, ...existing })
    }
    if (role === 'check') {
      ctx.checkStartHeadBySession.set(launchedSessionId, memberHeads)
    }
  } catch (error) {
    if (!continuedCandidate) {
      await ctx.deps.stopSession(launchedSessionId).catch(() => undefined)
    }
    throw error
  }

  emitSignal(
    ctx,
    workstreamId,
    'stage-session-launched',
    `${stage.id}:${roundPlan.targetRound ?? 0}:${launchedSessionId}`,
    `Launched ${role} session ${launchedSessionId} (${castResult.agent}, ${castResult.reason}) for ${stage.name}`,
    false
  )

  return { ok: true, workstream: updated, binding: newBinding }
}
