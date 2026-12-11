import { buildStageBrief } from '../../shared/fork-workstreams/pipeline-stage-brief'
import { isInteractiveBrainstormStage } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type { StageSessionBinding } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { emitSignal, readHeadsForMembers, type PipelineRuntimeContext } from './pipeline-context'
import { evaluateStageSkipConditions, isLocalHostId } from './pipeline-git-readers'
import { fileCastOrSkillFailureDecision, resolveStageCast } from './pipeline-member-selection'
import {
  findPriorLockedTest,
  findStageAndState,
  resolveStageInputsContext
} from './pipeline-stage-helpers'
import { workstreamError } from './workstream-escalation-port'

export async function openStage(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  stageId: string
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const run = workstream.pipelineRun
  if (!run || run.status !== 'running') {
    return
  }
  const found = findStageAndState(run, stageId)
  if (!found) {
    return
  }
  const { stage, state } = found
  if (state.status !== 'waiting') {
    return
  }

  // 1. Evaluate skip conditions (unless required)
  const skipResult = await evaluateStageSkipConditions(workstream, stage, {
    resolveLocalWorkspace: ctx.deps.resolveLocalWorkspace,
    readGitDiffNumstat: ctx.readGitDiffNumstat,
    readGitChangedFiles: ctx.readGitChangedFiles,
    runShellSkipCondition: ctx.runShellSkipCondition,
    readPeerMemberState: ctx.deps.readPeerMemberState
  })
  if (skipResult?.met) {
    const at = new Date(ctx.now()).toISOString()
    await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (!draftRun || draftRun.id !== run.id || !draftState || draftState.status !== 'waiting') {
        return
      }
      draftRun.currentStageId = stage.id
      draftState.status = 'skipped'
      draftState.skippedBy = 'condition'
      draftState.skipReason = skipResult.reason
      draftState.finishedAt = at
      draft.activity.push({
        at,
        kind: 'stage-skipped',
        summary: `${stage.name} skipped: ${skipResult.reason}`,
        subject: stage.id
      })
      draftRun.updatedAt = at
    })
    emitSignal(
      ctx,
      workstreamId,
      'stage-skipped',
      `${stage.id}:${state.round}`,
      `${stage.name} skipped (${skipResult.reason})`,
      true
    )
    await advanceAfterStage(ctx, workstreamId, stage.id)
    return
  }

  const startingCommits = await readHeadsForMembers(ctx, workstream, workstream.members)
  const inheritedLockedTest =
    stage.gate.kind === 'evidence' &&
    stage.gate.check === 'fails-at-base-passes-now' &&
    !state.lockedTest
      ? findPriorLockedTest(run, stage.id)
      : null

  // 2. Interactive stage: Quirky launches native chat in home folder
  if (stage.interactive) {
    const nativeBrainstorm = isInteractiveBrainstormStage(stage)
    const readOnlyPaths: string[] = []
    if (!nativeBrainstorm && workstream.members.length > 0) {
      for (const member of workstream.members) {
        if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
          const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
          if (resolved) {
            readOnlyPaths.push(resolved.path)
          }
        }
      }
    } else if (
      !nativeBrainstorm &&
      workstream.members.length === 0 &&
      workstream.anchorRepoId &&
      ctx.deps.resolveAnchorRepoPath
    ) {
      const anchorPath = await ctx.deps.resolveAnchorRepoPath(workstream.anchorRepoId)
      if (anchorPath) {
        readOnlyPaths.push(anchorPath)
      }
    }

    const castResult = await resolveStageCast(ctx, {
      workstream,
      cast: stage.cast,
      override: state.castOverrides.work ?? null,
      role: 'work',
      stageSkill: stage.skill,
      allowPromptOnly: state.allowPromptOnly,
      isRemoteMember: false,
      memberPath: null,
      authorFamilies: []
    })

    if (!castResult.ok) {
      const at = new Date(ctx.now()).toISOString()
      await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (!draftRun || draftRun.id !== run.id || !draftState) {
          return
        }
        draftRun.currentStageId = stage.id
        draftState.status = 'waiting-on-you'
        draftState.openedAt = at
        draftState.startingCommitByMember = startingCommits
        draft.activity.push({
          at,
          kind: 'stage-opened',
          summary: `Opened interactive stage ${stage.name}`,
          subject: stage.id
        })
        draftRun.updatedAt = at
      })
      emitSignal(
        ctx,
        workstreamId,
        'stage-opened',
        `${stage.id}:0`,
        `Opened ${stage.name} (waiting on user in interactive session)`,
        false
      )
      await fileCastOrSkillFailureDecision(ctx, {
        workstreamId,
        runId: run.id,
        stage,
        state,
        role: 'work',
        round: null,
        stageSkill: stage.skill,
        memberKeys: [],
        castFailure: castResult,
        signalSummary: `Could not launch interactive stage ${stage.name}: ${castResult.kind}`
      })
      return
    }

    const inputsCtx = resolveStageInputsContext(run, stage)
    const brief = buildStageBrief({
      workstreamName: workstream.name,
      stage,
      role: 'work',
      round: null,
      skillPointer: state.allowPromptOnly ? null : stage.skill,
      prompt: stage.prompt,
      resolvedInputs: inputsCtx.resolvedInputs,
      missingInputs: inputsCtx.missingInputs,
      previousHandoff: inputsCtx.previousHandoff,
      readOnlyPaths,
      ...(nativeBrainstorm ? { memberInspectionWorkstreamId: workstreamId } : {})
    })

    const { sessionId, start } = await ctx.deps.launchWorker({
      workstream,
      stage,
      role: 'work',
      member: null,
      memberPath: workstream.home.folderPath,
      surface: 'chat',
      agent: castResult.agent,
      model: castResult.model,
      effort: castResult.effort,
      brief,
      readOnly: false,
      interactive: true
    })

    const at = new Date(ctx.now()).toISOString()
    const binding: StageSessionBinding = {
      sessionId,
      role: 'work',
      memberKey: null,
      hostId: workstream.ownerHostId,
      surface: 'chat',
      agent: castResult.agent,
      model: castResult.model,
      family: castResult.family,
      castReason: castResult.reason,
      round: null,
      relaunchOf: null,
      taintedAsAuthor: false,
      startedAt: at,
      endedAt: null
    }

    let committed = false
    try {
      await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (
          draft.archivedAt !== null ||
          draftRun?.id !== run.id ||
          draftRun.status !== 'running' ||
          draftRun.currentStageId !== run.currentStageId ||
          draftState?.status !== 'waiting'
        ) {
          return
        }
        committed = true
        draftRun.currentStageId = stage.id
        draftState.status = 'waiting-on-you'
        draftState.openedAt = at
        draftState.startingCommitByMember = startingCommits
        if (inheritedLockedTest) {
          draftState.lockedTest = inheritedLockedTest
        }
        draftState.sessions.push(binding)
        draft.activity.push({
          at,
          kind: 'stage-opened',
          summary: `Opened interactive stage ${stage.name}`,
          subject: stage.id
        })
        draftRun.updatedAt = at
      })
    } catch (error) {
      await ctx.deps.stopSession(sessionId).catch(() => undefined)
      throw error
    }
    if (!committed) {
      await ctx.deps.stopSession(sessionId).catch(() => undefined)
      return
    }
    try {
      await start?.()
    } catch (error) {
      await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (
          draftRun?.id !== run.id ||
          draftRun.currentStageId !== stage.id ||
          draftState?.status !== 'waiting-on-you' ||
          !draftState.sessions.some(
            (session) => session.sessionId === sessionId && session.endedAt === null
          )
        ) {
          return
        }
        draftRun.currentStageId = run.currentStageId
        draftRun.stages[stage.id] = state
        const activityIndex = draft.activity.findLastIndex(
          (entry) => entry.kind === 'stage-opened' && entry.subject === stage.id && entry.at === at
        )
        if (activityIndex !== -1) {
          draft.activity.splice(activityIndex, 1)
        }
      })
      throw error
    }
    emitSignal(
      ctx,
      workstreamId,
      'stage-opened',
      `${stage.id}:0`,
      `Opened interactive stage ${stage.name} (session ${sessionId})`,
      false
    )
    return
  }

  // 3. Non-interactive stage
  const at = new Date(ctx.now()).toISOString()
  const initialRound = stage.rounds ? 1 : 0
  await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[stage.id]
    if (!draftRun || draftRun.id !== run.id || !draftState || draftState.status !== 'waiting') {
      return
    }
    draftRun.currentStageId = stage.id
    draftState.status = stage.rounds ? 'in-round' : 'open'
    draftState.round = initialRound
    draftState.openedAt = at
    draftState.startingCommitByMember = startingCommits
    if (inheritedLockedTest) {
      draftState.lockedTest = inheritedLockedTest
    }
    draft.activity.push({
      at,
      kind: 'stage-opened',
      summary: `Opened stage ${stage.name}`,
      subject: stage.id
    })
    draftRun.updatedAt = at
  })

  const inputsCtx = resolveStageInputsContext(run, stage)
  const missingNote =
    inputsCtx.missingInputs.length > 0
      ? ` (missing inputs: ${inputsCtx.missingInputs.join(', ')})`
      : ''
  const handoffHint = inputsCtx.previousHandoff !== null ? ' — previous handoff available' : ''
  emitSignal(
    ctx,
    workstreamId,
    'stage-opened',
    `${stage.id}:${initialRound}`,
    `Opened stage ${stage.name}${missingNote}${handoffHint}`,
    false
  )
}

export async function advanceAfterStage(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  stageId: string
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const run = workstream.pipelineRun
  if (!run || run.status !== 'running') {
    return
  }
  const index = run.definition.stages.findIndex((s) => s.id === stageId)
  if (index === -1) {
    return
  }
  const nextStage = run.definition.stages[index + 1]
  if (nextStage) {
    await openStage(ctx, workstreamId, nextStage.id)
    return
  }

  const at = new Date(ctx.now()).toISOString()
  await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    if (!draftRun || draftRun.id !== run.id || draftRun.status !== 'running') {
      return
    }
    draftRun.status = 'completed'
    draftRun.currentStageId = null
    draftRun.updatedAt = at
    draft.activity.push({
      at,
      kind: 'pipeline-completed',
      summary: `Pipeline "${draftRun.definition.name}" completed`,
      subject: draftRun.id
    })
  })

  emitSignal(
    ctx,
    workstreamId,
    'pipeline-complete',
    run.id,
    `Pipeline "${run.definition.name}" completed after ${run.definition.stages[index]!.name}`,
    true
  )
  ctx.deps.onPipelineCompleted?.(workstreamId)
}

export async function passAndAdvanceStage(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  stageId: string,
  passedBy: 'gate' | 'approved' | 'accepted'
): Promise<Workstream> {
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const run = workstream.pipelineRun
  if (!run) {
    throw workstreamError('pipeline_not_active', 'Workstream has no active pipeline.')
  }
  const found = findStageAndState(run, stageId)
  if (!found) {
    throw workstreamError('stage_not_found', `Stage "${stageId}" not found.`)
  }
  const at = new Date(ctx.now()).toISOString()
  const liveSessionIds: string[] = []
  const laterStages = run.definition.stages.slice(found.index + 1)
  const laterStageMayContinue = laterStages.some(
    (later) => later.continueSession || later.rounds?.fix?.continueSession
  )
  const lastContinuableBindingId = laterStageMayContinue
    ? (found.state.sessions
        .toReversed()
        .find(
          (b) =>
            b.endedAt === null &&
            (b.role === 'work' || b.role === 'fix') &&
            b.surface === 'chat' &&
            isLocalHostId(b.hostId, workstream.ownerHostId)
        )?.sessionId ?? null)
    : null

  const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[stageId]
    if (!draftRun || draftRun.id !== run.id || !draftState) {
      return
    }
    draftState.status = 'passed'
    draftState.passedBy = passedBy
    draftState.finishedAt = at
    for (const binding of draftState.sessions) {
      if (binding.endedAt === null && binding.sessionId !== lastContinuableBindingId) {
        binding.endedAt = at
        liveSessionIds.push(binding.sessionId)
      }
    }
    draft.activity.push({
      at,
      kind: 'stage-passed',
      summary: `${found.stage.name} passed (${passedBy})`,
      subject: stageId
    })
    draftRun.updatedAt = at
  })

  for (const sessionId of liveSessionIds) {
    await ctx.deps.stopSession(sessionId).catch(() => undefined)
    ctx.deps.onSessionStopped?.(workstreamId, sessionId)
  }

  emitSignal(
    ctx,
    workstreamId,
    'stage-passed',
    `${stageId}:${found.state.round}`,
    `${found.stage.name} passed (${passedBy})`,
    true
  )
  await advanceAfterStage(ctx, workstreamId, stageId)
  return ctx.deps.workstreams.get(workstreamId).workstream ?? updated
}
