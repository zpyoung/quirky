import type { FixPacketSpec } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { CastResolutionResult } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { submitFixPackets } from './lens-round'
import {
  lensRoundError,
  listRounds,
  requireDraftStage,
  requireRound,
  type RoundSelector
} from './lens-round-locate'
import type { FixPacketDispatchPlan, FixPacketDispatchTarget } from './lens-round-rulings'
import {
  assertOrchestrator,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  type PipelineRuntimeContext
} from './pipeline-context'
import { isLocalHostId } from './pipeline-git-readers'
import { fileCastOrSkillFailureDecision, resolveStageCast } from './pipeline-member-selection'
import { findUnsettledStageDecision, type PipelineCaller } from './pipeline-stage-helpers'
import { scheduleReviewFixPass } from './review-stage-fix-schedule'
import { scheduleTaskGraphPass, scopedWorkerFor } from './stage-kind-runtime'
import { nowIso, workerBinding } from './task-graph-engine'
import { lockedPaths } from './task-graph-model'

export type SubmitFixPacketsParams = RoundSelector & { stageId?: string; packets: FixPacketSpec[] }

type FixCast = Extract<CastResolutionResult, { ok: true }>

type FixPlan = { dispatch: FixPacketDispatchPlan; cast: FixCast }

/** Who launches the fixers and how wide, for the stage kinds that run lens rounds. */
function fixerSettings(stage: PipelineStage) {
  if (stage.kind === 'task-graph' && stage.taskGraph) {
    return { width: stage.taskGraph.width, cast: stage.taskGraph.implementerCast ?? stage.cast }
  }
  if (stage.kind === 'review' && stage.review) {
    return { width: stage.review.fixers.width, cast: stage.review.fixers.cast ?? stage.cast }
  }
  throw lensRoundError(
    'wrong_stage_kind',
    `Stage "${stage.id}" does not run fix packets.`,
    'invalid_argument'
  )
}

async function resolveTargets(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  state: StageRunState,
  packets: readonly FixPacketSpec[]
): Promise<Record<string, FixPacketDispatchTarget>> {
  const targets: Record<string, FixPacketDispatchTarget> = {}
  for (const memberKey of new Set(packets.map((packet) => packet.memberKey))) {
    const member = workstream.members.find((candidate) => candidate.workspaceKey === memberKey)
    const resolved = member ? await ctx.deps.resolveLocalWorkspace(memberKey) : null
    if (!member || !resolved || !isLocalHostId(member.hostId, workstream.ownerHostId)) {
      continue
    }
    const green =
      state.taskGraph?.greenByMember[memberKey] ?? state.review?.greenByMember[memberKey]
    const head = resolved.kind === 'git' ? await ctx.readGitHead(resolved.path) : null
    targets[memberKey] = {
      member,
      memberPath: resolved.path,
      memberKind: resolved.kind,
      base: green ?? head ?? ''
    }
  }
  return targets
}

async function planFixDispatch(
  ctx: PipelineRuntimeContext,
  input: {
    workstream: Workstream
    runId: string
    stage: PipelineStage
    state: StageRunState
    checkpointId: string | null
    packets: readonly FixPacketSpec[]
  }
): Promise<FixPlan> {
  const { workstream, runId, stage, state, checkpointId, packets } = input
  const settings = fixerSettings(stage)
  const targets = await resolveTargets(ctx, workstream, state, packets)
  const cast = await resolveStageCast(ctx, {
    workstream,
    cast: settings.cast,
    override: state.castOverrides.fix ?? null,
    role: 'fix',
    stageSkill: null,
    allowPromptOnly: true,
    isRemoteMember: false,
    memberPath: Object.values(targets).at(0)?.memberPath ?? null,
    authorFamilies: []
  })
  if (!cast.ok) {
    const kind = cast.kind === 'missing-skill' ? 'missing-skill' : 'cast-fallback'
    if (!findUnsettledStageDecision(workstream, runId, stage.id, kind)) {
      await fileCastOrSkillFailureDecision(ctx, {
        workstreamId: workstream.id,
        runId,
        stage,
        state,
        role: 'fix',
        round: null,
        stageSkill: null,
        memberKeys: Object.keys(targets),
        castFailure: cast,
        signalSummary: `Could not launch fixers for ${stage.name}`
      })
    }
    throw lensRoundError('fix_cast_unavailable', `${stage.name} cannot launch its fixers: ${kind}.`)
  }
  const graph = state.taskGraph
  const held =
    graph && checkpointId !== null
      ? lockedPaths(
          graph,
          (item) =>
            item.kind === 'task' &&
            item.record.status === 'accepted' &&
            item.record.heldBy.includes(checkpointId)
        )
      : null
  return {
    cast,
    dispatch: {
      cast: { agent: cast.agent, model: cast.model, effort: cast.effort },
      width: settings.width,
      targets,
      ...(held ? { heldLockPaths: held } : {})
    }
  }
}

/** The engine launches fix sessions without binding them to the stage, so the monitor cannot see them. */
async function bindFixSessions(
  ctx: PipelineRuntimeContext,
  wsId: string,
  runId: string,
  stageId: string,
  cast: FixCast
): Promise<void> {
  const at = nowIso(ctx)
  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const state = requireDraftStage(draft, runId, stageId)
    const bound = new Set(state.sessions.map((binding) => binding.sessionId))
    for (const owner of listRounds(state)) {
      for (const packet of owner.round.fixPackets) {
        const { sessionId, status } = packet.record
        const member = draft.members.find(
          (candidate) => candidate.workspaceKey === packet.memberKey
        )
        if (sessionId === null || status !== 'running' || bound.has(sessionId) || !member) {
          continue
        }
        state.sessions.push(workerBinding({ sessionId, role: 'fix', member, cast, at }))
        bound.add(sessionId)
      }
    }
  })
}

/**
 * Submits fix packets with the cast, width and member targets the stage kind defines, binds the
 * launched fix sessions to the stage, then runs the pass that keeps them moving: the fix-batch
 * driver for a Review stage, a task-graph pass for checkpoint fixes.
 */
export async function submitFixPacketsForStage(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: SubmitFixPacketsParams,
  caller: PipelineCaller
): Promise<Workstream> {
  const wsId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(wsId)
  assertOrchestrator(workstream, caller)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)
  const located = requireRound(state, params, stage.name)
  const plan = await planFixDispatch(ctx, {
    workstream,
    runId: run.id,
    stage,
    state,
    checkpointId: located.checkpointId,
    packets: params.packets
  })
  const updated = await submitFixPackets(
    ctx,
    wsId,
    { ...params, ...plan.dispatch },
    caller,
    scopedWorkerFor(ctx)
  )
  await bindFixSessions(ctx, wsId, run.id, stage.id, plan.cast)
  if (stage.kind === 'review') {
    scheduleReviewFixPass(ctx, wsId, stage.id)
  } else {
    scheduleTaskGraphPass(ctx, wsId, stage.id)
  }
  return updated
}
