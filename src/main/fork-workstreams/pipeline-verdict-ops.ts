import {
  effectiveRoundCap,
  findingsSignature,
  isOneShotReviewer
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  StageSessionBinding,
  WorkstreamStageHandoffParams,
  WorkstreamStageVerdictParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import {
  emitSignal,
  fileRoundCapDecision,
  readHeadsForMembers,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  roundStartKey,
  type PipelineRuntimeContext
} from './pipeline-context'
import { extractHeadFromFingerprint, isLocalHostId } from './pipeline-git-readers'
import { passAndAdvanceStage } from './pipeline-open-ops'
import { reviewerRevisionApproved } from './pipeline-review-revision'
import type { PipelineCaller } from './pipeline-stage-helpers'
import { isAuthor } from './workstream-authorship'
import { workstreamError } from './workstream-escalation-port'

async function appendVerdictRefused(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  stageId: string | undefined,
  reason: string
): Promise<void> {
  const at = new Date(ctx.now()).toISOString()
  try {
    await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      draft.activity.push({
        at,
        kind: 'stage-verdict-refused',
        summary: reason,
        subject: stageId ?? null
      })
    })
  } catch {
    // Best-effort activity recording when workstream exists.
  }
}

async function refuseTaintedCheckVerdict(
  ctx: PipelineRuntimeContext,
  args: {
    workstreamId: string
    stageId: string
    sessionId: string
    isRoundStage: boolean
    activitySummary: string
    errorMessage: string
  }
): Promise<never> {
  const atRefused = new Date(ctx.now()).toISOString()
  await ctx.deps.workstreams.mutate(args.workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[args.stageId]
    const draftBinding = draftState?.sessions.findLast(
      (s) =>
        s.sessionId === args.sessionId &&
        s.role === 'check' &&
        s.endedAt === null &&
        (!args.isRoundStage || s.round === draftState.round)
    )
    if (draftBinding) {
      draftBinding.taintedAsAuthor = true
    }
    draft.activity.push({
      at: atRefused,
      kind: 'stage-verdict-refused',
      summary: args.activitySummary,
      subject: args.stageId
    })
  })
  throw workstreamError('verdict_from_author', args.errorMessage)
}

export async function writeHandoff(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: Omit<WorkstreamStageHandoffParams, 'id'>,
  caller: PipelineCaller
): Promise<Workstream> {
  if (caller.agentSessionId === null) {
    throw workstreamError(
      'caller_not_allowed',
      'Only an orchestrator or bound stage session can write handoff.'
    )
  }
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)

  const isOrchestrator = workstream.orchestrator.agentSessionId === caller.agentSessionId
  const callerBinding = state.sessions.find((s) => s.sessionId === caller.agentSessionId)
  if (!isOrchestrator && !callerBinding) {
    throw workstreamError(
      'caller_not_allowed',
      'Only the orchestrator or a session bound to the current stage can record handoff.'
    )
  }

  const at = new Date(ctx.now()).toISOString()
  return ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    if (!draftRun || draftRun.id !== run.id) {
      throw workstreamError('pipeline_not_active', 'Pipeline is no longer active.')
    }
    const draftState = draftRun.stages[stage.id]
    if (!draftState) {
      throw workstreamError('stage_not_found', `Stage "${stage.id}" not found.`)
    }
    draftState.handoffNote = params.note
    if (params.outputs) {
      draftState.outputs = { ...draftState.outputs, ...params.outputs }
    }
    if (params.testCommand !== undefined || params.testFile !== undefined) {
      const memberKey =
        callerBinding?.memberKey ??
        workstream.members[0]?.workspaceKey ??
        workstream.home.workspaceKey
      draftState.declaredTest = {
        memberKey,
        command: params.testCommand ?? draftState.declaredTest?.command ?? '',
        testFilePath: params.testFile ?? draftState.declaredTest?.testFilePath ?? ''
      }
    }
    draftRun.updatedAt = at
  })
}

export async function recordVerdict(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: Omit<WorkstreamStageVerdictParams, 'id'>,
  caller: PipelineCaller
): Promise<Workstream> {
  if (params.verdict === 'fail' && params.findingKeys.length === 0) {
    throw new PublicRpcError(
      'invalid_argument',
      'invalid_argument',
      [],
      undefined,
      'A fail verdict must include at least one finding key.'
    )
  }

  if (caller.agentSessionId === null) {
    if (id) {
      await appendVerdictRefused(ctx, id, params.stageId, 'null caller')
    }
    throw workstreamError('caller_not_allowed', 'Unverified callers cannot record verdicts.')
  }

  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)

  let targetBinding: StageSessionBinding | undefined
  let relayedBy: 'orchestrator' | null = null

  if (params.relayedFrom !== undefined) {
    if (workstream.orchestrator.agentSessionId !== caller.agentSessionId) {
      await appendVerdictRefused(
        ctx,
        workstreamId,
        stage.id,
        `caller ${caller.agentSessionId} is not orchestrator`
      )
      throw workstreamError(
        'caller_not_allowed',
        'Only the orchestrator can relay remote verdicts.'
      )
    }
    targetBinding = state.sessions.findLast(
      (s) =>
        s.sessionId === params.relayedFrom &&
        s.role === 'check' &&
        !isLocalHostId(s.hostId, workstream.ownerHostId) &&
        s.endedAt === null &&
        (stage.rounds === null || s.round === state.round)
    )
    if (!targetBinding) {
      await appendVerdictRefused(
        ctx,
        workstreamId,
        stage.id,
        `relayedFrom ${params.relayedFrom} is not an active current-round remote check binding`
      )
      throw workstreamError(
        'caller_not_allowed',
        'relayedFrom must name an active current-round remote check session bound to this stage.'
      )
    }
    relayedBy = 'orchestrator'
  } else {
    targetBinding = state.sessions.findLast(
      (s) =>
        s.sessionId === caller.agentSessionId &&
        s.role === 'check' &&
        isLocalHostId(s.hostId, workstream.ownerHostId) &&
        s.endedAt === null &&
        (stage.rounds === null || s.round === state.round)
    )
    if (!targetBinding) {
      await appendVerdictRefused(
        ctx,
        workstreamId,
        stage.id,
        `session ${caller.agentSessionId} is not an active current-round local check binding`
      )
      throw workstreamError(
        'caller_not_allowed',
        'Only an active current-round local check session bound to this stage can record a verdict.'
      )
    }
    if (isAuthor(workstream, caller.agentSessionId) || targetBinding.taintedAsAuthor) {
      await appendVerdictRefused(
        ctx,
        workstreamId,
        stage.id,
        `Verdict from ${caller.agentSessionId} refused: session is an author`
      )
      throw workstreamError(
        'verdict_from_author',
        `Session ${caller.agentSessionId} is an author and cannot record a reviewer verdict. Ask the orchestrator to close this check and relaunch a fresh one for the same stage and workspace.`
      )
    }
  }

  const oneShotReview = isOneShotReviewer(stage)
  const round = targetBinding.round ?? (oneShotReview ? 1 : Math.max(1, state.round))
  const memberKey = targetBinding.memberKey ?? '_home_'
  const reviewedMembers = targetBinding.memberKey
    ? workstream.members.filter((m) => m.workspaceKey === targetBinding.memberKey)
    : workstream.members

  if (relayedBy === null) {
    const roundRecord =
      stage.rounds !== null ? state.rounds.find((record) => record.round === round) : undefined
    for (const member of reviewedMembers) {
      if (!isLocalHostId(member.hostId, workstream.ownerHostId)) {
        continue
      }
      const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
      if (resolved?.kind !== 'git') {
        continue
      }
      if ((await ctx.readGitDirty(resolved.path)) === true) {
        await refuseTaintedCheckVerdict(ctx, {
          workstreamId,
          stageId: stage.id,
          sessionId: targetBinding.sessionId,
          isRoundStage: stage.rounds !== null,
          activitySummary: `Verdict from ${caller.agentSessionId} refused: dirty working tree on ${member.workspaceKey}`,
          errorMessage: `The check cannot record a verdict while ${member.workspaceKey} has uncommitted changes. Have the author leave a clean commit, then ask the orchestrator to close this checker and relaunch a fresh check for the same workspace.`
        })
      }
      const checkLaunchHead = ctx.checkStartHeadBySession.get(targetBinding.sessionId)?.[
        member.workspaceKey
      ]
      const hasFixInRound =
        stage.rounds !== null &&
        state.sessions.some(
          (s) =>
            (s.role === 'fix' || s.role === 'work') &&
            s.round === round &&
            (s.memberKey === null || s.memberKey === member.workspaceKey)
        )
      const hasPriorFixOrWork = state.sessions.some(
        (s) =>
          (s.role === 'fix' || s.role === 'work') &&
          (stage.rounds === null || (s.round !== null && s.round < round)) &&
          (s.memberKey === null || s.memberKey === member.workspaceKey)
      )
      const fallbackBaseline = !hasFixInRound
        ? (extractHeadFromFingerprint(roundRecord?.treeFingerprintByMember[member.workspaceKey]) ??
          ctx.roundStartHeadByRoundKey.get(roundStartKey(run.id, stage.id, round))?.[
            member.workspaceKey
          ] ??
          (!hasPriorFixOrWork ? state.startingCommitByMember[member.workspaceKey] : undefined))
        : undefined
      const baselineHead = checkLaunchHead ?? fallbackBaseline
      if (baselineHead) {
        const currentHead = await ctx.readGitHead(resolved.path)
        if (currentHead && currentHead !== baselineHead) {
          await refuseTaintedCheckVerdict(ctx, {
            workstreamId,
            stageId: stage.id,
            sessionId: targetBinding.sessionId,
            isRoundStage: stage.rounds !== null,
            activitySummary: `Verdict from ${caller.agentSessionId} refused: HEAD moved on ${member.workspaceKey} (${baselineHead.slice(0, 8)} -> ${currentHead.slice(0, 8)})`,
            errorMessage: `HEAD moved in ${member.workspaceKey} after the check started. Once the author's commit is ready and the worktree is clean, ask the orchestrator to close this checker and relaunch a fresh check for the same workspace.`
          })
        }
      }
    }
  }

  const headByMember = await readHeadsForMembers(ctx, workstream, reviewedMembers)
  const sig = params.verdict === 'fail' ? findingsSignature(params.findingKeys) : null

  const prevRound =
    params.verdict === 'fail' && stage.rounds?.stopOnNoProgress && round > 1
      ? state.rounds.find((record) => record.round === round - 1)
      : undefined
  const sameFindings =
    prevRound?.findingsSignature !== undefined &&
    prevRound.findingsSignature !== null &&
    prevRound.findingsSignature === sig

  const cap = effectiveRoundCap(stage, state)
  const atCap = !oneShotReview && params.verdict === 'fail' && round >= cap
  const at = new Date(ctx.now()).toISOString()
  let needsReviewerRevision = false

  const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    if (!draftRun || draftRun.id !== run.id) {
      throw workstreamError('pipeline_not_active', 'Pipeline is no longer active.')
    }
    const draftState = draftRun.stages[stage.id]
    if (!draftState) {
      throw workstreamError('stage_not_found', `Stage "${stage.id}" not found.`)
    }
    const draftBinding = draftState.sessions.findLast(
      (s) =>
        s.sessionId === targetBinding.sessionId &&
        s.role === 'check' &&
        s.endedAt === null &&
        (stage.rounds === null || s.round === draftState.round)
    )
    if (!draftBinding) {
      throw workstreamError(
        'caller_not_allowed',
        'Check session binding is no longer active for the current round.'
      )
    }
    if (
      relayedBy === null &&
      (isAuthor(draft, targetBinding.sessionId) || draftBinding.taintedAsAuthor)
    ) {
      throw workstreamError(
        'verdict_from_author',
        `Session ${targetBinding.sessionId} is an author and cannot record a reviewer verdict.`
      )
    }
    if (
      oneShotReview &&
      draftState.verdicts.some(
        (v) =>
          v.memberKey === memberKey &&
          (v.round > round ||
            (v.round === round &&
              (v.status === 'fail' || v.bySessionId === draftBinding.sessionId)))
      )
    ) {
      throw workstreamError(
        'round_check_required',
        'This review already has a verdict; use a fresh check after revision.'
      )
    }
    draftState.verdicts.push({
      bySessionId: targetBinding.sessionId,
      relayedBy,
      memberKey,
      round,
      status: params.verdict,
      summary: params.summary,
      findingKeys: [...params.findingKeys],
      headByMember,
      at
    })
    const roundRecord = draftState.rounds.find((record) => record.round === round)
    if (roundRecord && sig !== null) {
      roundRecord.findingsSignature = sig
    }
    needsReviewerRevision =
      oneShotReview &&
      params.verdict === 'fail' &&
      !reviewerRevisionApproved(draft, run.id, stage.id, round)
    if (needsReviewerRevision) {
      draftState.status = 'waiting-on-you'
    }
    draftRun.updatedAt = at
  })

  if (oneShotReview && params.verdict === 'fail') {
    emitSignal(
      ctx,
      workstreamId,
      'stage-gate-failed',
      `${stage.id}:${round}`,
      `${stage.name} did not pass review: ${params.summary}`,
      false
    )
    if (needsReviewerRevision) {
      await fileRoundCapDecision(
        ctx,
        updated,
        updated.pipelineRun!,
        stage,
        updated.pipelineRun!.stages[stage.id]!,
        round,
        [memberKey],
        'cap'
      )
    }
    return ctx.deps.workstreams.get(workstreamId).workstream
  }

  const memberKeys = reviewedMembers.map((m) => m.workspaceKey)
  if (sameFindings) {
    emitSignal(
      ctx,
      workstreamId,
      'stage-rounds-ended',
      `${stage.id}:${round}`,
      `${stage.name} rounds ended (no-progress: repeated same findings in round ${round})`,
      false
    )
    if (stage.gate.kind === 'orchestrator') {
      return passAndAdvanceStage(ctx, workstreamId, stage.id, 'gate')
    }
    await fileRoundCapDecision(
      ctx,
      updated,
      updated.pipelineRun!,
      stage,
      updated.pipelineRun!.stages[stage.id]!,
      round,
      memberKeys,
      'no-progress'
    )
    return ctx.deps.workstreams.get(workstreamId).workstream
  }

  if (atCap) {
    emitSignal(
      ctx,
      workstreamId,
      'stage-round-finished',
      `${stage.id}:${round}`,
      `${stage.name} round ${round} of ${cap} finished with ${params.findingKeys.length} finding(s)`,
      false
    )
    emitSignal(
      ctx,
      workstreamId,
      'stage-rounds-ended',
      `${stage.id}:${round}`,
      `${stage.name} reached round cap (${round} of ${cap})`,
      false
    )
    await fileRoundCapDecision(
      ctx,
      updated,
      updated.pipelineRun!,
      stage,
      updated.pipelineRun!.stages[stage.id]!,
      round,
      memberKeys,
      'cap'
    )
    return ctx.deps.workstreams.get(workstreamId).workstream
  }

  emitSignal(
    ctx,
    workstreamId,
    'stage-round-finished',
    `${stage.id}:${round}`,
    params.verdict === 'pass'
      ? `${stage.name} round ${round} passed: ${params.summary}`
      : `${stage.name} round ${round} finished (${params.findingKeys.length} findings); fix may start`,
    false
  )
  return updated
}
