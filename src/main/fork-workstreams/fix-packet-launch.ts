import type {
  FixPacketRecord,
  FixPacketSpec,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { CastResolutionResult } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import {
  lensRoundError,
  listRounds,
  requireDraftRound,
  requireDraftStage,
  type RoundOwner
} from './lens-round-locate'
import {
  dispatchFixPacket,
  serializeFixDispatch,
  stoppedPacketRecord,
  type FixPacketDispatchPlan,
  type FixPacketDispatchTarget
} from './lens-round-rulings'
import { emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import { isLocalHostId } from './pipeline-git-readers'
import { fileCastOrSkillFailureDecision, resolveStageCast } from './pipeline-member-selection'
import { findUnsettledStageDecision } from './pipeline-stage-helpers'
import { ScopeLockedError, type ScopedWorker } from './scoped-worker'
import { nowIso, workerBinding } from './task-graph-engine'
import { listWorkItems, lockedPaths } from './task-graph-model'

export type FixCast = Extract<CastResolutionResult, { ok: true }>

export type FixPlan = { dispatch: FixPacketDispatchPlan; cast: FixCast }

/** Who launches the fixers and how wide, for the stage kinds that run lens rounds. */
export function fixerSettings(stage: PipelineStage) {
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

export async function planFixDispatch(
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
export async function bindFixSessions(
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

type Launched = { packet: FixPacketRecord; record: TaskRunRecord; memberPath: string }

type LaunchBudget = { free: number; busyScopes: Set<string> }

function runningFixers(state: StageRunState): number {
  const graph = state.taskGraph
  if (graph) {
    return listWorkItems(graph).filter(
      (item) => item.record.status === 'running' && item.record.degraded !== 'remote-serial'
    ).length
  }
  return listRounds(state)
    .flatMap((owner) => owner.round.fixPackets)
    .filter((packet) => packet.record.status === 'running').length
}

function overlaps(scopeFiles: readonly string[], taken: ReadonlySet<string>): boolean {
  return scopeFiles.some((path) => taken.has(path))
}

async function launchRound(
  ctx: PipelineRuntimeContext,
  worker: ScopedWorker,
  input: {
    workstream: Workstream
    runId: string
    stage: PipelineStage
    state: StageRunState
    owner: RoundOwner
  },
  budget: LaunchBudget
): Promise<void> {
  const { workstream, runId, stage, state, owner } = input
  const pending = owner.round.fixPackets.filter(
    (packet) =>
      packet.record.status === 'pending' &&
      packet.record.sessionId === null &&
      !overlaps(packet.scopeFiles, budget.busyScopes)
  )
  if (pending.length === 0) {
    return
  }
  let plan: FixPlan
  try {
    plan = await planFixDispatch(ctx, {
      workstream,
      runId,
      stage,
      state,
      checkpointId: owner.checkpointId,
      packets: pending
    })
  } catch (error) {
    // the cast decision is already filed; the packets wait for the orchestrator's answer
    if (error instanceof PublicRpcError && error.reason === 'fix_cast_unavailable') {
      return
    }
    throw error
  }
  const held = plan.dispatch.heldLockPaths ?? new Set<string>()
  const launched: Launched[] = []
  for (const packet of pending) {
    const target = plan.dispatch.targets[packet.memberKey]
    if (!target) {
      // a packet whose member is gone would stay pending forever and block the round
      launched.push({
        packet,
        record: stoppedPacketRecord(
          new Error(`member ${packet.memberKey} no longer resolves to a local dispatch target`)
        ),
        memberPath: ''
      })
      continue
    }
    if (budget.free <= 0) {
      break
    }
    if (overlaps(packet.scopeFiles, budget.busyScopes) || overlaps(packet.scopeFiles, held)) {
      continue
    }
    try {
      const record = await dispatchFixPacket(worker, {
        workstream,
        stage,
        owner,
        packet,
        plan: plan.dispatch
      })
      launched.push({ packet, record, memberPath: target.memberPath })
    } catch (error) {
      if (error instanceof ScopeLockedError) {
        continue
      }
      launched.push({ packet, record: stoppedPacketRecord(error), memberPath: target.memberPath })
      continue
    }
    budget.free -= 1
    for (const path of packet.scopeFiles) {
      budget.busyScopes.add(path)
    }
  }
  if (launched.length === 0) {
    return
  }
  await recordLaunched(ctx, worker, { workstream, runId, stage, owner, launched })
  await bindFixSessions(ctx, workstream.id, runId, stage.id, plan.cast)
}

async function recordLaunched(
  ctx: PipelineRuntimeContext,
  worker: ScopedWorker,
  input: {
    workstream: Workstream
    runId: string
    stage: PipelineStage
    owner: RoundOwner
    launched: Launched[]
  }
): Promise<void> {
  const { workstream, runId, stage, owner, launched } = input
  const rejected: Launched[] = []
  try {
    await ctx.deps.workstreams.mutate(workstream.id, (draft) => {
      rejected.length = 0
      const draftState = requireDraftStage(draft, runId, stage.id)
      const draftOwner = requireDraftRound(draftState, owner)
      for (const entry of launched) {
        const stored = draftOwner.round.fixPackets.find((packet) => packet.id === entry.packet.id)
        if (stored?.record.status === 'pending' && stored.record.sessionId === null) {
          stored.record = entry.record
        } else {
          rejected.push(entry)
        }
      }
      if (draft.pipelineRun) {
        draft.pipelineRun.updatedAt = nowIso(ctx)
      }
    })
  } catch (error) {
    for (const entry of launched) {
      await worker.discard(entry.record, entry.memberPath).catch(() => undefined)
    }
    throw error
  }
  for (const entry of rejected) {
    await worker.discard(entry.record, entry.memberPath).catch(() => undefined)
  }
  for (const entry of launched) {
    if (entry.record.status === 'stopped' && !rejected.includes(entry)) {
      emitSignal(
        ctx,
        workstream.id,
        'stage-task-stopped',
        `${stage.id}:${owner.checkpointId ?? 'review'}-r${owner.round.round}-${entry.packet.id}:launch:${ctx.now()}`,
        `Fix packet ${entry.packet.id} stopped: ${entry.record.stopReason ?? 'dispatch failed'}`,
        false
      )
    }
  }
}

/**
 * Launches pending fix packets of a stage's lens rounds, in submission order, while fixers run
 * below the stage width. A packet that shares files with running work waits; a packet whose
 * dispatch fails, or whose member no longer resolves, is recorded stopped. It is the only
 * dispatcher of checkpoint fix packets, so a packet never launches twice. Called at the end of each stage pass so a freed slot refills.
 */
export async function launchPendingFixPackets(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  worker: ScopedWorker
): Promise<void> {
  await serializeFixDispatch(ctx, wsId, stageId, async () => {
    const { workstream } = ctx.deps.workstreams.get(wsId)
    const run = workstream.pipelineRun
    const stage = run?.definition.stages.find((candidate) => candidate.id === stageId)
    const state = run?.stages[stageId]
    if (
      !run ||
      run.status !== 'running' ||
      run.currentStageId !== stageId ||
      !stage ||
      !state ||
      (stage.kind !== 'review' && stage.kind !== 'task-graph')
    ) {
      return
    }
    const graph = state.taskGraph
    if (graph && (graph.mainTreePaused || graph.approval === 'pending')) {
      return
    }
    const owners = listRounds(state).filter((owner) =>
      owner.round.fixPackets.some((packet) => packet.record.status === 'pending')
    )
    const free = fixerSettings(stage).width - runningFixers(state)
    if (owners.length === 0 || free <= 0) {
      return
    }
    const busyScopes = new Set(
      listRounds(state)
        .flatMap((owner) => owner.round.fixPackets)
        .filter((packet) => packet.record.status === 'running')
        .flatMap((packet) => packet.scopeFiles)
    )
    const budget: LaunchBudget = { free, busyScopes }
    for (const owner of owners) {
      await launchRound(ctx, worker, { workstream, runId: run.id, stage, state, owner }, budget)
    }
  })
}
