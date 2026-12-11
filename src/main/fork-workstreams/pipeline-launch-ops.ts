import { buildStageBrief } from '../../shared/fork-workstreams/pipeline-stage-brief'
import {
  effectiveRelaunches,
  effectiveRoundCap,
  isOneShotReviewer
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  CastOverride,
  PipelineRun,
  PipelineStage,
  StageLaunchResult,
  StageRoundRecord,
  StageRunState,
  StageSessionBinding,
  WorkstreamStageLaunchParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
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
import { isLocalHostId, isRemoteTreeFingerprintDirty } from './pipeline-git-readers'
import { planRoundAndRelaunch } from './pipeline-round-launch-plan'
import {
  fileCastOrSkillFailureDecision,
  resolveLaunchMember,
  resolveStageCast
} from './pipeline-member-selection'
import { passAndAdvanceStage } from './pipeline-open-ops'
import {
  findContinueSessionCandidate,
  resolveStageInputsContext,
  type PipelineCaller
} from './pipeline-stage-helpers'
import { authorFamilies, isAuthor } from './workstream-authorship'
import { workstreamError } from './workstream-escalation-port'

async function preflightCheck(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  members: readonly Member[],
  scoped: boolean
): Promise<Record<string, string>> {
  const heads: Record<string, string> = {}
  for (const member of members) {
    let head: string | null | undefined
    let dirty: boolean
    if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
      const workspace = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
      if (workspace?.kind !== 'git') {
        continue
      }
      head = await ctx.readGitHead(workspace.path)
      dirty = (await ctx.readGitDirty(workspace.path)) === true
    } else {
      const peer = await ctx.deps
        .readPeerMemberState?.(member.hostId, member.workspaceKey)
        .catch(() => null)
      head = peer?.head
      // A workstream-wide local check has no peer verdict; only a scoped peer check uses this fence.
      dirty = scoped && peer != null && isRemoteTreeFingerprintDirty(peer.treeFingerprint)
    }
    if (dirty) {
      throw workstreamError(
        'member_commit_first',
        `Cannot launch a reviewer: ${member.workspaceKey} on ${member.hostId} has uncommitted changes. Resume the author in that workspace or ask the owner to handle the changes. Commit the intended changes and leave the worktree clean, then retry the check.`,
        { memberKey: member.workspaceKey, hostId: member.hostId }
      )
    }
    if (head) {
      heads[member.workspaceKey] = head
    }
  }
  return heads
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
  if (!isOneShotReviewer(stage)) {
    return launchStageSession(ctx, workstream, run, stage, state, params)
  }
  const launchKey = `${workstreamId}:${stage.id}`
  if (ctx.inFlightReviewerLaunches.has(launchKey)) {
    throw workstreamError('stage_not_open', 'A reviewer stage session is already launching.')
  }
  ctx.inFlightReviewerLaunches.add(launchKey)
  try {
    return await launchStageSession(ctx, workstream, run, stage, state, params)
  } finally {
    ctx.inFlightReviewerLaunches.delete(launchKey)
  }
}

async function launchStageSession(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun,
  stage: PipelineStage,
  state: StageRunState,
  params: Omit<WorkstreamStageLaunchParams, 'id'>
): Promise<StageLaunchResult> {
  const workstreamId = workstream.id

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
  const checkHeads =
    role === 'check' ? await preflightCheck(ctx, workstream, reviewMembers, member !== null) : null
  const checkFingerprints =
    role === 'check' && roundPlan.targetRound !== null
      ? await collectMemberFingerprints(ctx, workstream, reviewMembers)
      : null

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
      const currentFingerprints =
        checkFingerprints ?? (await collectMemberFingerprints(ctx, workstream, reviewMembers))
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
    if (
      candidate &&
      (await ctx.deps.isSessionAlive(candidate.sessionId)) &&
      (role !== 'check' ||
        canContinueAsChecker(ctx.deps.workstreams.get(workstreamId).workstream, candidate))
    ) {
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
          interactive: false
        })
      ).sessionId

  let newBinding!: StageSessionBinding
  let updated!: Workstream
  try {
    const fingerprints =
      checkFingerprints ??
      (roundPlan.targetRound !== null
        ? await collectMemberFingerprints(ctx, workstream, reviewMembers)
        : {})
    const memberHeads =
      checkHeads ??
      (roundPlan.targetRound !== null
        ? await readHeadsForMembers(ctx, workstream, reviewMembers)
        : {})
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
      if (
        isOneShotReviewer(stage) &&
        planRoundAndRelaunch({
          workstream: draft,
          run: draftRun,
          stage,
          state: draftStageState,
          role,
          memberKey,
          explicitRelaunch: params.relaunch === true
        }).targetRound !== roundPlan.targetRound
      ) {
        throw workstreamError(
          'round_check_required',
          'The reviewer revision changed during launch.'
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

function canContinueAsChecker(workstream: Workstream, candidate: StageSessionBinding): boolean {
  return (
    !isAuthor(workstream, candidate.sessionId) &&
    !Object.values(workstream.pipelineRun?.stages ?? {}).some((state) =>
      state.sessions.some(
        (binding) => binding.sessionId === candidate.sessionId && binding.taintedAsAuthor
      )
    )
  )
}
