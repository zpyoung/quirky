import {
  applyStageDecisionOutcome,
  optionsForStageDecision,
  type StageOutcomeTransition
} from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import type {
  PipelineStage,
  StageRunState,
  WorkstreamStageSkipRequestParams,
  WorkstreamStageSkipRequestResult
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  Decision,
  DecisionSettlement
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  emitSignal,
  isLiaisonPipelineSignal,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  type PipelineEffect,
  type PipelineRuntimeContext
} from './pipeline-context'
import { advanceAfterStage } from './pipeline-open-ops'
import {
  buildStageDecisionQuestion,
  createEmptyStageState,
  findStageAndState,
  type PipelineCaller
} from './pipeline-stage-helpers'
import { onStageKindDecisionSettled, stageKindSettlementEffect } from './stage-kind-settle'
import { withdrawDecisionsInDraft } from './workstream-decision-ledger-edits'
import type { UserAnswer } from './workstream-decision-records'
import { workstreamError } from './workstream-escalation-port'

function undoPreviousOptionEffects(
  stage: PipelineStage,
  state: StageRunState,
  decisionId: string,
  previousOptionId: string | null
): void {
  if (previousOptionId === 'more-rounds') {
    state.extraRounds = Math.max(0, state.extraRounds - 1)
  } else if (previousOptionId === 'keep-trying') {
    const inc = stage.gate.kind === 'evidence' ? stage.gate.attempts : 3
    state.extraAttempts = Math.max(0, state.extraAttempts - inc)
  } else if (previousOptionId === 'allow-more') {
    const inc = Math.max(1, stage.limits.relaunches)
    state.extraRelaunches = Math.max(0, state.extraRelaunches - inc)
  } else if (previousOptionId === 'prompt-only') {
    state.allowPromptOnly = false
  } else if (previousOptionId === 'relax' || previousOptionId?.startsWith('allow:')) {
    for (const role of ['work', 'check', 'fix'] as const) {
      if (state.castOverrides[role]?.decisionId === decisionId) {
        delete state.castOverrides[role]
      }
    }
  }
}

function buildTransitionEffects(
  draft: Workstream,
  decision: Decision,
  stage: PipelineStage,
  stageState: StageRunState,
  transition: StageOutcomeTransition,
  choice: UserAnswer,
  at: string,
  extraStopIds: string[] = [],
  extraWithdrawn: { decisionId: string; askId: string | null; batchId: string | null }[] = []
): PipelineEffect[] {
  const effects: PipelineEffect[] = []
  const run = draft.pipelineRun!

  const allWithdrawn = [...extraWithdrawn]
  if (transition.withdrawOtherRunDecisions) {
    allWithdrawn.push(
      ...withdrawDecisionsInDraft(
        draft,
        (candidate) => candidate.id !== decision.id && candidate.stage?.pipelineRunId === run.id,
        'Withdrawn: pipeline stopped',
        at
      )
    )
  }

  const stopSet = new Set([...extraStopIds, ...transition.stopSessionIds])
  if (stopSet.size > 0) {
    for (const s of Object.values(run.stages)) {
      for (const binding of s.sessions) {
        if (stopSet.has(binding.sessionId) && binding.endedAt === null) {
          binding.endedAt = at
        }
      }
    }
    effects.push({ kind: 'stop-sessions', sessionIds: [...stopSet] })
  }

  if (allWithdrawn.length > 0) {
    effects.push({
      kind: 'retire-withdrawn',
      workstream: structuredClone(draft),
      withdrawn: allWithdrawn
    })
  }

  if (transition.resetTimersForSessionId) {
    effects.push({ kind: 'reset-timers', sessionId: transition.resetTimersForSessionId })
  }

  if (transition.relaunchSessionId) {
    effects.push({
      kind: 'relaunch-notice',
      stageId: stage.id,
      sessionId: transition.relaunchSessionId
    })
  }

  if (transition.forwardAnswerToWorkerSessionId) {
    effects.push({
      kind: 'forward-worker-answer',
      sessionId: transition.forwardAnswerToWorkerSessionId,
      answer: choice
    })
  }

  for (const signalKind of transition.signals) {
    const subject =
      signalKind === 'pipeline-stopped'
        ? run.id
        : signalKind === 'stage-decision-settled'
          ? decision.id
          : `${stage.id}:${stageState.round}`
    const summary =
      signalKind === 'stage-decision-settled'
        ? (transition.notifyOrchestratorText ??
          `Stage decision settled (${decision.stage?.kind}): ${choice.label}`)
        : signalKind === 'pipeline-stopped'
          ? `Pipeline "${run.definition.name}" stopped`
          : `${stage.name}: ${signalKind}`
    effects.push({
      kind: 'signal',
      signalKind,
      subject,
      summary,
      toLiaison: isLiaisonPipelineSignal(signalKind)
    })
  }

  if (transition.openNextStageAfterStageId) {
    effects.push({
      kind: 'advance-after-stage',
      stageId: transition.openNextStageAfterStageId
    })
  }

  return effects
}

export async function requestSkip(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: Omit<WorkstreamStageSkipRequestParams, 'id'>,
  caller: PipelineCaller
): Promise<WorkstreamStageSkipRequestResult> {
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)

  const isOrchestrator =
    caller.agentSessionId !== null &&
    workstream.orchestrator.agentSessionId === caller.agentSessionId
  const isUser = caller.userTransport === true && !isOrchestrator
  if (!isUser && !isOrchestrator) {
    throw workstreamError('caller_not_allowed', 'Only the user or orchestrator can skip a stage.')
  }

  if (isUser) {
    const at = new Date(ctx.now()).toISOString()
    const liveSessionIds: string[] = []
    let withdrawn: { decisionId: string; askId: string | null; batchId: string | null }[] = []

    const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (!draftRun || draftRun.id !== run.id || !draftState) {
        return
      }
      draftState.status = 'skipped'
      draftState.skippedBy = 'user'
      draftState.skipReason = params.reason
      draftState.finishedAt = at
      for (const binding of draftState.sessions) {
        if (binding.endedAt === null) {
          binding.endedAt = at
          liveSessionIds.push(binding.sessionId)
        }
      }
      withdrawn = withdrawDecisionsInDraft(
        draft,
        (d) => d.stage?.pipelineRunId === run.id && d.stage.stageId === stage.id,
        'Withdrawn: stage skipped by user',
        at
      )
      draft.activity.push({
        at,
        kind: 'stage-skipped',
        summary: `${stage.name} skipped by user: ${params.reason}`,
        subject: stage.id
      })
      draftRun.updatedAt = at
    })

    for (const sessionId of liveSessionIds) {
      await ctx.deps.stopSession(sessionId).catch(() => undefined)
      ctx.deps.onSessionStopped?.(workstreamId, sessionId)
    }
    if (withdrawn.length > 0) {
      await ctx.deps.retireWithdrawnAsks?.(updated, withdrawn)
    }
    emitSignal(
      ctx,
      workstreamId,
      'stage-skipped',
      `${stage.id}:${state.round}`,
      `${stage.name} skipped by user: ${params.reason}`,
      true
    )
    await advanceAfterStage(ctx, workstreamId, stage.id)
    return { workstream: ctx.deps.workstreams.get(workstreamId).workstream }
  }

  const question = buildStageDecisionQuestion({
    kind: 'stage-skip',
    stage,
    state,
    reason: params.reason
  })
  const { decision } = await ctx.deps.decisions.fileForPipeline(workstreamId, {
    question,
    options: optionsForStageDecision('stage-skip'),
    stage: {
      kind: 'stage-skip',
      pipelineRunId: run.id,
      stageId: stage.id,
      round: stage.rounds ? state.round : null,
      sessionId: null,
      skill: null,
      degradedFrom: [],
      memberKeys: []
    }
  })
  return {
    workstream: ctx.deps.workstreams.get(workstreamId).workstream,
    decision
  }
}

export function applySettlementInDraft(
  draft: Workstream,
  decision: Decision,
  choice: UserAnswer,
  at: string
): PipelineEffect[] {
  const meta = decision.stage
  const run = draft.pipelineRun
  if (!meta || !run || run.id !== meta.pipelineRunId) {
    return []
  }
  const stage = run.definition.stages.find((candidate) => candidate.id === meta.stageId)
  const stageState = run.stages[meta.stageId]
  if (!stage || !stageState) {
    return []
  }

  const settledBy = decision.settlement?.by ?? 'user'
  const transition = applyStageDecisionOutcome(draft, decision, choice, settledBy, at)
  if (!transition.applied) {
    return []
  }
  const effects = buildTransitionEffects(draft, decision, stage, stageState, transition, choice, at)
  const kindEffect = stageKindSettlementEffect(stage, decision, choice)
  return kindEffect ? [...effects, kindEffect] : effects
}

export function applyReopenInDraft(
  draft: Workstream,
  decision: Decision,
  previous: DecisionSettlement,
  corrected: UserAnswer,
  at: string
): PipelineEffect[] {
  const meta = decision.stage
  const run = draft.pipelineRun
  if (!meta || !run || run.id !== meta.pipelineRunId) {
    return []
  }
  if (previous.optionId === corrected.optionId && previous.text === corrected.text) {
    return []
  }
  const found = findStageAndState(run, meta.stageId)
  if (!found) {
    return []
  }
  const { stage, state, index } = found

  if (run.status === 'completed' || run.status === 'stopped') {
    run.status = 'running'
  }

  const rolledBackStageIds = new Set<string>()
  const stopSessionIds: string[] = []
  for (let i = index + 1; i < run.definition.stages.length; i += 1) {
    const laterStage = run.definition.stages[i]!
    const laterState = run.stages[laterStage.id]
    if (laterState) {
      for (const binding of laterState.sessions) {
        if (binding.endedAt === null) {
          stopSessionIds.push(binding.sessionId)
        }
      }
    }
    run.stages[laterStage.id] = createEmptyStageState(laterStage.id)
    rolledBackStageIds.add(laterStage.id)
  }

  const withdrawn =
    rolledBackStageIds.size > 0
      ? withdrawDecisionsInDraft(
          draft,
          (candidate) =>
            candidate.id !== decision.id &&
            candidate.stage?.pipelineRunId === run.id &&
            rolledBackStageIds.has(candidate.stage.stageId),
          'Withdrawn: earlier stage decision reopened',
          at
        )
      : []

  undoPreviousOptionEffects(stage, state, decision.id, previous.optionId)
  run.currentStageId = stage.id
  state.status = stage.rounds ? 'in-round' : 'open'
  state.passedBy = null
  state.skippedBy = null
  state.skipReason = null
  state.finishedAt = null

  const transition = applyStageDecisionOutcome(draft, decision, corrected, 'user', at)
  const effects = buildTransitionEffects(
    draft,
    decision,
    stage,
    state,
    transition,
    corrected,
    at,
    stopSessionIds,
    withdrawn
  )

  const kindEffect = stageKindSettlementEffect(stage, decision, corrected)
  if (kindEffect) {
    effects.push(kindEffect)
  }
  effects.push({
    kind: 'signal',
    signalKind: 'stage-decision-reopened',
    subject: decision.id,
    summary: `Reopened decision for ${stage.name}: ${corrected.label}`,
    toLiaison: false
  })
  return effects
}

export async function runEffects(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  effects: PipelineEffect[]
): Promise<void> {
  for (const effect of effects) {
    switch (effect.kind) {
      case 'stop-sessions': {
        for (const sessionId of effect.sessionIds) {
          await ctx.deps.stopSession(sessionId).catch((error) => {
            console.warn('[pipelines] failed to stop session', sessionId, error)
          })
          ctx.deps.onSessionStopped?.(workstreamId, sessionId)
        }
        break
      }
      case 'retire-withdrawn': {
        await ctx.deps.retireWithdrawnAsks?.(effect.workstream, effect.withdrawn)
        break
      }
      case 'reset-timers': {
        ctx.deps.onTimersReset?.(workstreamId, effect.sessionId)
        break
      }
      case 'relaunch-notice': {
        emitSignal(
          ctx,
          workstreamId,
          'stage-session-idle',
          `${effect.stageId}:0:${effect.sessionId}`,
          `Stuck session ${effect.sessionId} stopped for relaunch`,
          false
        )
        break
      }
      case 'forward-worker-answer': {
        await ctx.deps.forwardWorkerAnswer?.(effect.sessionId, effect.answer)
        break
      }
      case 'signal': {
        emitSignal(
          ctx,
          workstreamId,
          effect.signalKind,
          effect.subject,
          effect.summary,
          effect.toLiaison
        )
        break
      }
      case 'advance-after-stage': {
        await advanceAfterStage(ctx, workstreamId, effect.stageId)
        break
      }
      case 'stage-kind-settled': {
        onStageKindDecisionSettled(ctx, workstreamId, effect)
        break
      }
    }
  }
}
