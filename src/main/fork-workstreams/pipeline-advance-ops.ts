import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import { effectiveAttempts } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  GateRunIntent,
  MemberGateCheckResult,
  PipelineRun,
  PipelineStage,
  StageAdvanceResult,
  StageDecisionDegradedReason,
  StageDecisionKind,
  StageRunState,
  StageStatus,
  WorkstreamStageAdvanceParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  Decision,
  DecisionFloor
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  emitSignal,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  type PipelineRuntimeContext
} from './pipeline-context'
import { needsFeatureImplementationReview } from './pipeline-feature-implementation'
import {
  buildLockedTestMetadata,
  evaluateReviewerGate,
  findMissingOutputs,
  selectEvidenceGateMembers
} from './pipeline-member-selection'
import { passAndAdvanceStage } from './pipeline-open-ops'
import { buildStageDecisionQuestion, type PipelineCaller } from './pipeline-stage-helpers'
import { workstreamError } from './workstream-escalation-port'

async function fileApprovalAndWait(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  pipelineRunId: string,
  stage: PipelineStage,
  state: StageRunState,
  input: {
    kind: StageDecisionKind
    question: string
    floor?: DecisionFloor
    degradedFrom: StageDecisionDegradedReason[]
    memberKeys: string[]
  }
): Promise<Decision> {
  const { decision } = await ctx.deps.decisions.fileForPipeline(workstreamId, {
    ...(input.floor ? { floor: input.floor } : {}),
    question: input.question,
    options: optionsForStageDecision(input.kind),
    stage: {
      kind: input.kind,
      pipelineRunId,
      stageId: stage.id,
      round: stage.rounds ? state.round : null,
      sessionId: null,
      skill: null,
      degradedFrom: input.degradedFrom,
      memberKeys: input.memberKeys
    }
  })
  await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[stage.id]
    if (draftRun && draftRun.id === pipelineRunId && draftState) {
      draftState.status = 'waiting-on-you'
      draftRun.updatedAt = new Date(ctx.now()).toISOString()
    }
  })
  return decision
}

async function finishStageGatePassed(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  stage: PipelineStage,
  gateResults?: MemberGateCheckResult[]
): Promise<StageAdvanceResult> {
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const run = workstream.pipelineRun!
  const state = run.stages[stage.id]!

  if (stage.handoffApproval) {
    const question = buildStageDecisionQuestion({
      kind: 'handoff-approval',
      stage,
      state
    })
    const decision = await fileApprovalAndWait(ctx, workstreamId, run.id, stage, state, {
      kind: 'handoff-approval',
      question,
      degradedFrom: [],
      memberKeys: workstream.members.map((m) => m.workspaceKey)
    })
    return {
      outcome: 'needs-decision',
      workstream: ctx.deps.workstreams.get(workstreamId).workstream,
      decision,
      ...(gateResults ? { gateResults } : {})
    }
  }

  const updated = await passAndAdvanceStage(ctx, workstreamId, stage.id, 'gate')
  return {
    outcome: 'passed',
    workstream: updated,
    ...(gateResults ? { gateResults } : {})
  }
}

async function evaluateEvidenceGate(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  workstream: Workstream,
  run: PipelineRun,
  stage: PipelineStage,
  state: StageRunState
): Promise<StageAdvanceResult> {
  const priorStatus: StageStatus = state.status
  const membersToCheck = await selectEvidenceGateMembers(ctx, workstream, run, stage, state)

  let gateResults: MemberGateCheckResult[]
  try {
    gateResults = await ctx.deps.gateRunner.runGate({
      workstream,
      stage,
      stageRun: state,
      members: membersToCheck,
      pipelineRunId: run.id,
      persistGateIntent: async (intent: GateRunIntent | null) => {
        await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
          const draftRun = draft.pipelineRun
          const draftState = draftRun?.stages[stage.id]
          if (!draftRun || draftRun.id !== run.id || !draftState) {
            return
          }
          if (intent) {
            draftState.status = 'checking-gate'
            draftState.gateRun = intent
          } else {
            if (draftState.status === 'checking-gate') {
              draftState.status = priorStatus
            }
            draftState.gateRun = null
          }
          draftRun.updatedAt = new Date(ctx.now()).toISOString()
        })
      }
    })
  } catch (error) {
    await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (draftRun && draftRun.id === run.id && draftState) {
        if (draftState.status === 'checking-gate') {
          draftState.status = priorStatus
        }
        draftState.gateRun = null
      }
    })
    throw error
  }

  const hasCheckError = gateResults.some((r) => r.status === 'check-error')
  const hasFailed = gateResults.some((r) => r.status === 'failed')
  const hasCommitFirstOrBusy = gateResults.some(
    (r) => r.status === 'commit-first' || r.status === 'member-busy'
  )
  const notApplicableResults = gateResults.filter((r) => r.status === 'not-applicable')
  const anyReproModified = gateResults.some((r) => r.reproTestModifiedByFix === true)

  const at = new Date(ctx.now()).toISOString()
  const mergeGateResultsInDraft = (draftState: StageRunState): void => {
    draftState.status = priorStatus
    draftState.gateRun = null
    draftState.gateResults = gateResults
    if (anyReproModified) {
      draftState.reproTestModifiedByFix = true
    }
    for (const result of gateResults) {
      if (result.newCheckWrittenPaths && result.newCheckWrittenPaths.length > 0) {
        const existing = draftState.checkWrittenPaths[result.memberKey] ?? []
        const byPath = new Map(existing.map((entry) => [entry.path, entry]))
        for (const added of result.newCheckWrittenPaths) {
          byPath.set(added.path, added)
        }
        draftState.checkWrittenPaths[result.memberKey] = [...byPath.values()]
      }
    }
  }

  if (hasCheckError) {
    const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (!draftRun || draftRun.id !== run.id || !draftState) {
        return
      }
      mergeGateResultsInDraft(draftState)
      draftState.consecutiveCheckErrors += 1
      draft.activity.push({
        at,
        kind: 'stage-gate-failed',
        summary: `${stage.name} gate check error (${draftState.consecutiveCheckErrors})`,
        subject: stage.id
      })
      draftRun.updatedAt = at
    })
    const updatedState = updated.pipelineRun!.stages[stage.id]!
    emitSignal(
      ctx,
      workstreamId,
      'stage-gate-failed',
      `${stage.id}:${updatedState.round}`,
      `${stage.name} gate hit check error (${updatedState.consecutiveCheckErrors}): ${gateResults.map((r) => `${r.memberKey}: ${r.summary}`).join('; ')}`,
      false
    )
    if (updatedState.consecutiveCheckErrors >= 3) {
      const decision = await fileApprovalAndWait(ctx, workstreamId, run.id, stage, updatedState, {
        kind: 'check-errors',
        question: buildStageDecisionQuestion({
          kind: 'check-errors',
          stage,
          state: updatedState
        }),
        degradedFrom: [],
        memberKeys: gateResults.filter((r) => r.status === 'check-error').map((r) => r.memberKey)
      })
      return {
        outcome: 'gate-failed',
        workstream: ctx.deps.workstreams.get(workstreamId).workstream,
        gateResults,
        decision
      }
    }
    return { outcome: 'gate-failed', workstream: updated, gateResults }
  }

  if (hasFailed) {
    const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (!draftRun || draftRun.id !== run.id || !draftState) {
        return
      }
      mergeGateResultsInDraft(draftState)
      draftState.consecutiveCheckErrors = 0
      draftState.attempts += 1
      draft.activity.push({
        at,
        kind: 'stage-gate-failed',
        summary: `${stage.name} gate failed (attempt ${draftState.attempts})`,
        subject: stage.id
      })
      draftRun.updatedAt = at
    })
    const updatedState = updated.pipelineRun!.stages[stage.id]!
    const cap = effectiveAttempts(stage, updatedState)
    emitSignal(
      ctx,
      workstreamId,
      'stage-gate-failed',
      `${stage.id}:${updatedState.round}`,
      `${stage.name} gate failed (attempt ${updatedState.attempts} of ${cap}): ${gateResults.map((r) => `${r.memberKey}: ${r.summary}`).join('; ')}`,
      false
    )
    if (updatedState.attempts >= cap) {
      const decision = await fileApprovalAndWait(ctx, workstreamId, run.id, stage, updatedState, {
        kind: 'attempts-exhausted',
        question: buildStageDecisionQuestion({
          kind: 'attempts-exhausted',
          stage,
          state: updatedState,
          effectiveAttemptsCount: cap
        }),
        degradedFrom: [],
        memberKeys: gateResults.filter((r) => r.status === 'failed').map((r) => r.memberKey)
      })
      return {
        outcome: 'gate-failed',
        workstream: ctx.deps.workstreams.get(workstreamId).workstream,
        gateResults,
        decision
      }
    }
    return { outcome: 'gate-failed', workstream: updated, gateResults }
  }

  if (hasCommitFirstOrBusy) {
    const updated = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (!draftRun || draftRun.id !== run.id || !draftState) {
        return
      }
      mergeGateResultsInDraft(draftState)
      draftRun.updatedAt = at
    })
    emitSignal(
      ctx,
      workstreamId,
      'stage-gate-failed',
      `${stage.id}:${state.round}`,
      `${stage.name} gate deferred: ${gateResults.map((r) => `${r.memberKey}: ${r.status}`).join('; ')}`,
      false
    )
    return { outcome: 'gate-failed', workstream: updated, gateResults }
  }

  // All applicable members passed. Compute lockedTest if test-fails-now.
  const lockedTest =
    stage.gate.kind === 'evidence' && stage.gate.check === 'test-fails-now' && state.declaredTest
      ? await buildLockedTestMetadata(ctx, workstream, run.id, stage.id, state.declaredTest)
      : null

  await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[stage.id]
    if (!draftRun || draftRun.id !== run.id || !draftState) {
      return
    }
    mergeGateResultsInDraft(draftState)
    draftState.consecutiveCheckErrors = 0
    if (lockedTest) {
      draftState.lockedTest = lockedTest
    }
    draftRun.updatedAt = at
  })

  if (notApplicableResults.length > 0) {
    const degradedReasons = new Set<StageDecisionDegradedReason>()
    for (const result of notApplicableResults) {
      if (result.reason === 'folder-workspace') {
        degradedReasons.add('folder')
      } else if (result.reason === 'remote-host-unsupported') {
        degradedReasons.add('remote-host-unsupported')
      }
    }
    const degradedFrom = [...degradedReasons]
    const memberKeys = notApplicableResults.map((r) => r.memberKey)
    const latestState =
      ctx.deps.workstreams.get(workstreamId).workstream.pipelineRun!.stages[stage.id]!
    const decision = await fileApprovalAndWait(ctx, workstreamId, run.id, stage, latestState, {
      kind: 'stage-approval',
      question: buildStageDecisionQuestion({
        kind: 'stage-approval',
        stage,
        state: latestState,
        degradedFrom,
        memberKeys,
        mergedHandoff: stage.handoffApproval
      }),
      degradedFrom,
      memberKeys
    })
    return {
      outcome: 'needs-decision',
      workstream: ctx.deps.workstreams.get(workstreamId).workstream,
      decision,
      gateResults
    }
  }

  emitSignal(
    ctx,
    workstreamId,
    'stage-gate-passed',
    `${stage.id}:${state.round}`,
    `${stage.name} gate passed`,
    false
  )
  return finishStageGatePassed(ctx, workstreamId, stage, gateResults)
}

export async function requestAdvance(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: Omit<WorkstreamStageAdvanceParams, 'id'>,
  caller: PipelineCaller
): Promise<StageAdvanceResult> {
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)

  const isOrchestrator =
    caller.agentSessionId !== null &&
    workstream.orchestrator.agentSessionId === caller.agentSessionId
  const isBoundToStage =
    caller.agentSessionId !== null &&
    state.sessions.some((session) => session.sessionId === caller.agentSessionId)
  const allowed = stage.interactive
    ? isOrchestrator || caller.userTransport === true || isBoundToStage
    : isOrchestrator
  if (!allowed) {
    throw workstreamError('caller_not_allowed', 'Caller is not permitted to advance this stage.')
  }

  const flightKey = `${workstreamId}:${stage.id}`
  if (ctx.inFlightAdvances.has(flightKey) || state.status === 'checking-gate') {
    throw workstreamError(
      'stage_gate_in_progress',
      `Gate check for ${stage.name} is already running.`
    )
  }

  ctx.inFlightAdvances.add(flightKey)
  try {
    const missingOutputs = await findMissingOutputs(ctx, workstream, stage, state)
    if (missingOutputs.length > 0) {
      return {
        outcome: 'missing-outputs',
        workstream,
        missingOutputs
      }
    }

    if (stage.gate.kind === 'orchestrator') {
      return await finishStageGatePassed(ctx, workstreamId, stage)
    }

    const implementationReview = needsFeatureImplementationReview(run.definition, stage)
    if (stage.gate.kind === 'approval' || implementationReview) {
      const question = implementationReview
        ? 'Approve Implement after reviewing its handoff and verification evidence? Quirky did not run or verify tests for this gate.'
        : buildStageDecisionQuestion({
            kind: 'stage-approval',
            stage,
            state,
            mergedHandoff: stage.handoffApproval
          })
      const decision = await fileApprovalAndWait(ctx, workstreamId, run.id, stage, state, {
        kind: 'stage-approval',
        question,
        ...(implementationReview ? { floor: 'required-stage' } : {}),
        degradedFrom: [],
        memberKeys: workstream.members.map((m) => m.workspaceKey)
      })
      return {
        outcome: 'needs-decision',
        workstream: ctx.deps.workstreams.get(workstreamId).workstream,
        decision
      }
    }

    if (stage.gate.kind === 'reviewer') {
      const reviewCheck = await evaluateReviewerGate(ctx, workstream, stage, state)
      if (!reviewCheck.passed) {
        emitSignal(
          ctx,
          workstreamId,
          'stage-gate-failed',
          `${stage.id}:${state.round}`,
          `${stage.name} reviewer gate unmet: ${reviewCheck.reason}`,
          false
        )
        return {
          outcome: 'gate-failed',
          workstream,
          gateResults: reviewCheck.failedResults
        }
      }

      if (reviewCheck.relayedSummaries.length > 0) {
        const question = buildStageDecisionQuestion({
          kind: 'stage-approval',
          stage,
          state,
          degradedFrom: ['remote-check'],
          relayedSummaries: reviewCheck.relayedSummaries,
          mergedHandoff: stage.handoffApproval
        })
        const decision = await fileApprovalAndWait(ctx, workstreamId, run.id, stage, state, {
          kind: 'stage-approval',
          question,
          degradedFrom: ['remote-check'],
          memberKeys: reviewCheck.relayedMemberKeys
        })
        return {
          outcome: 'needs-decision',
          workstream: ctx.deps.workstreams.get(workstreamId).workstream,
          decision
        }
      }

      return await finishStageGatePassed(ctx, workstreamId, stage)
    }

    return await evaluateEvidenceGate(ctx, workstreamId, workstream, run, stage, state)
  } finally {
    ctx.inFlightAdvances.delete(flightKey)
  }
}
