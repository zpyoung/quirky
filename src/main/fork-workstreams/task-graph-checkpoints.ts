import type { CheckpointRecord } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { startLensRound } from './lens-round'
import { emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import { needsFixPacket } from './rulings-ledger'
import type { ScopedWorker } from './scoped-worker'
import {
  nowIso,
  pushActivity,
  readPassView,
  resolveEngine,
  resolveMemberTargets,
  type PassEnv,
  type TaskGraphEngine
} from './task-graph-engine'
import {
  checkpointsActive,
  newTaskRecord,
  openCheckpoints,
  requireDraftGraph,
  requireTaskGraphView,
  taskGraphError
} from './task-graph-model'
import { memberSettled } from './task-graph-readiness'

export type CheckpointWindow = {
  memberKey: string
  base: string
  head: string
  covers: string[]
}

const TERMINAL_PACKET_STATUSES: ReadonlySet<string> = new Set(['merged', 'stopped', 'dropped'])

/**
 * Opens a checkpoint over a window of merged subjects: records it, holds the merge of their
 * dependents, and starts a standard-depth round of the stage's checkpoint lenses. A launch failure
 * removes the checkpoint again so the next pass can retry.
 */
export async function openCheckpoint(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  window: CheckpointWindow
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const { run, state, config } = requireTaskGraphView(workstream, stageId)
  const graph = state.taskGraph
  const target = (await resolveMemberTargets(ctx, workstream)).get(window.memberKey)
  if (!graph || target?.kind !== 'git') {
    throw taskGraphError(
      'checkpoint_member_unavailable',
      'The window member is not a local git member.',
      'invalid_argument'
    )
  }
  const id = `cp${graph.checkpoints.length + 1}`
  const round = graph.checkpoints.length + 1
  const holds = graph.tasks
    .filter((task) => task.dependsOn.some((dep) => window.covers.includes(dep)))
    .filter((task) => {
      const status = graph.records[task.id]?.status
      return status !== undefined && status !== 'merged' && status !== 'dropped'
    })
    .map((task) => task.id)
  const criteria = window.covers
    .flatMap((coverId) => graph.tasks.filter((task) => task.id === coverId))
    .map(
      (task) =>
        `${task.id} ${task.title}\n${task.contract}\nAcceptance:\n${task.acceptance.map((c) => `- ${c}`).join('\n')}`
    )
    .join('\n\n')

  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftGraph = requireDraftGraph(draft, run.id, stageId)
    draftGraph.checkpoints.push({
      id,
      base: window.base,
      head: window.head,
      covers: window.covers,
      holds,
      status: 'open',
      round: null
    })
    for (const taskId of holds) {
      draftGraph.records[taskId]?.heldBy.push(id)
    }
  })
  try {
    await startLensRound(ctx, {
      wsId,
      stageId,
      lenses: config.checkpoints.lenses,
      round,
      mode: 'full',
      rangeBase: window.base,
      rangeHead: window.head,
      depth: 'standard',
      criteria,
      owner: 'checkpoint',
      checkpointId: id,
      member: target.member,
      memberPath: target.path,
      persist: (draftState, record) => {
        const checkpoint = draftState.taskGraph?.checkpoints.find((entry) => entry.id === id)
        if (checkpoint) {
          checkpoint.round = record
          checkpoint.status = 'reviewing'
        }
      }
    })
  } catch (error) {
    await ctx.deps.workstreams.mutate(wsId, (draft) => {
      const draftGraph = requireDraftGraph(draft, run.id, stageId)
      draftGraph.checkpoints = draftGraph.checkpoints.filter((entry) => entry.id !== id)
      for (const taskId of holds) {
        const record = draftGraph.records[taskId]
        if (record) {
          record.heldBy = record.heldBy.filter((held) => held !== id)
        }
      }
    })
    throw error
  }
  emitSignal(
    ctx,
    wsId,
    'stage-checkpoint-opened',
    `${stageId}:${id}`,
    `Checkpoint ${id} opened over ${window.covers.join(', ')}; it holds ${holds.length > 0 ? holds.join(', ') : 'nothing'}`,
    false
  )
}

/**
 * Closes a checkpoint: Quirky supersedes any running or accepted dependent whose scope a fix
 * changed since it forked, the orchestrator's rework rulings supersede others, and every remaining
 * dependent is ruled merge-as-is. Superseded work is discarded and returns to pending.
 */
export async function closeCheckpoint(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  checkpointId: string,
  worker: ScopedWorker,
  engine?: Partial<TaskGraphEngine>
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const { run, state } = requireTaskGraphView(workstream, stageId)
  const graph = state.taskGraph
  const checkpoint = graph?.checkpoints.find((entry) => entry.id === checkpointId)
  if (!graph || !checkpoint) {
    throw taskGraphError('checkpoint_not_found', `No checkpoint "${checkpointId}".`, 'not_found')
  }
  if (checkpoint.status === 'closed') {
    return
  }
  const targets = await resolveMemberTargets(ctx, workstream)
  const memberKey = graph.tasks.find((task) => task.id === checkpoint.covers[0])?.memberKey
  const dependents = new Set([
    ...checkpoint.holds,
    ...graph.tasks
      .filter((task) => task.dependsOn.some((dep) => checkpoint.covers.includes(dep)))
      .map((task) => task.id)
  ])
  const overlapped = new Set<string>()
  const eng = resolveEngine(engine)
  for (const taskId of dependents) {
    const record = graph.records[taskId]
    const spec = graph.tasks.find((task) => task.id === taskId)
    const target = spec ? targets.get(spec.memberKey) : undefined
    const green = spec ? graph.greenByMember[spec.memberKey] : undefined
    if (!spec || !target || !green || !record?.base || spec.memberKey !== memberKey) {
      continue
    }
    if (record.status !== 'running' && record.status !== 'accepted') {
      continue
    }
    if ((await eng.changedBetween(target.path, record.base, green, spec.scopeFiles)).length > 0) {
      overlapped.add(taskId)
    }
  }

  const at = nowIso(ctx)
  const superseded: { id: string; sessionId: string | null; memberKey: string }[] = []
  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftGraph = requireDraftGraph(draft, run.id, stageId)
    const draftCheckpoint = draftGraph.checkpoints.find((entry) => entry.id === checkpointId)
    if (!draftCheckpoint || draftCheckpoint.status === 'closed') {
      throw taskGraphError('checkpoint_not_open', `Checkpoint "${checkpointId}" is not open.`)
    }
    for (const taskId of dependents) {
      const record = draftGraph.records[taskId]
      if (!record || record.status === 'merged' || record.status === 'dropped') {
        continue
      }
      record.heldBy = record.heldBy.filter((held) => held !== checkpointId)
      const ruledByOrchestrator = record.reworkRulings.some(
        (ruling) => ruling.checkpointId === checkpointId && ruling.ruling === 'supersede'
      )
      const live = record.status === 'running' || record.status === 'accepted'
      if (!live) {
        record.reworkRulings = record.reworkRulings.filter(
          (ruling) => ruling.checkpointId !== checkpointId
        )
      } else if (ruledByOrchestrator || overlapped.has(taskId)) {
        if (!ruledByOrchestrator) {
          record.reworkRulings.push({
            checkpointId,
            ruling: 'supersede',
            reason: 'a checkpoint fix changed files in its scope',
            by: 'quirky'
          })
        }
        superseded.push({
          id: taskId,
          sessionId: record.status === 'running' ? record.sessionId : null,
          memberKey: draftGraph.tasks.find((task) => task.id === taskId)?.memberKey ?? ''
        })
        record.status = 'superseded'
      } else if (!record.reworkRulings.some((ruling) => ruling.checkpointId === checkpointId)) {
        record.reworkRulings.push({
          checkpointId,
          ruling: 'merge-as-is',
          reason: 'no checkpoint fix touched its scope or contract',
          by: 'quirky'
        })
      }
    }
    draftCheckpoint.status = 'closed'
    pushActivity(
      draft,
      'stage-checkpoint-closed',
      `Checkpoint ${checkpointId} closed; ${superseded.length} superseded`,
      checkpointId,
      at
    )
  })

  for (const entry of superseded) {
    if (entry.sessionId) {
      await ctx.deps.stopSession(entry.sessionId).catch(() => undefined)
    }
    const repoPath = targets.get(entry.memberKey)?.path
    const record = graph.records[entry.id]
    if (record && repoPath) {
      try {
        await worker.discard(record, repoPath)
      } catch {
        // stays 'superseded'; the scheduler's cleanup retries the removal
        continue
      }
    }
    await ctx.deps.workstreams.mutate(wsId, (draft) => {
      const draftGraph = requireDraftGraph(draft, run.id, stageId)
      const current = draftGraph.records[entry.id]
      if (current?.status === 'superseded') {
        draftGraph.records[entry.id] = { ...newTaskRecord(), heldBy: current.heldBy }
      }
    })
    emitSignal(
      ctx,
      wsId,
      'stage-task-superseded',
      `${stageId}:${entry.id}:${checkpointId}`,
      `${entry.id} was superseded by checkpoint ${checkpointId} and returns to pending`,
      false
    )
  }
  emitSignal(
    ctx,
    wsId,
    'stage-checkpoint-closed',
    `${stageId}:${checkpointId}`,
    `Checkpoint ${checkpointId} closed`,
    false
  )
}

function closable(env: PassEnv, checkpoint: CheckpointRecord): boolean {
  const view = readPassView(env)
  const round = checkpoint.round
  if (!view || !round) {
    return false
  }
  const reported = Object.values(round.lenses).every((lens) => lens.status === 'reported')
  const findingIds = new Set(
    Object.values(round.lenses).flatMap(
      (lens) => lens.report?.findings.map((finding) => finding.id) ?? []
    )
  )
  if (!reported) {
    return false
  }
  const accepted = (view.workstream.rulingsLedger ?? []).filter(
    (entry) => findingIds.has(entry.finding.id) && needsFixPacket(entry)
  )
  const packeted = new Set(round.fixPackets.flatMap((packet) => packet.findingIds))
  const memberKey = view.graph.tasks.find((task) => task.id === checkpoint.covers[0])?.memberKey
  return (
    (findingIds.size === 0 || round.rulingsComplete) &&
    accepted.every((entry) => packeted.has(entry.finding.id)) &&
    round.fixPackets.every((packet) => TERMINAL_PACKET_STATUSES.has(packet.record.status)) &&
    (memberKey === undefined || memberSettled(view.graph, memberKey))
  )
}

/** Syncs each open checkpoint's status with its round, and closes those that have nothing left. */
export async function advanceCheckpoints(env: PassEnv): Promise<void> {
  const first = readPassView(env)
  if (!first) {
    return
  }
  for (const { id } of openCheckpoints(first.graph)) {
    const checkpoint = readPassView(env)?.graph.checkpoints.find((entry) => entry.id === id)
    const round = checkpoint?.round
    if (!checkpoint || !round) {
      continue
    }
    const blocked = Object.values(round.lenses).some((lens) => lens.status === 'blocked')
    const status = blocked ? 'blocked' : round.rulingsComplete ? 'fixing' : 'reviewing'
    if (status !== checkpoint.status) {
      await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
        const current = requireDraftGraph(draft, env.runId, env.stageId).checkpoints.find(
          (entry) => entry.id === id
        )
        if (current && current.status !== 'closed') {
          current.status = status
        }
      })
    }
    if (!blocked && closable(env, checkpoint)) {
      await closeCheckpoint(env.ctx, env.wsId, env.stageId, id, env.worker, env.engine)
    }
  }
}

/** Opens a checkpoint per member whose merged window holds an unreviewed subject, up to `maxOpen`. */
export async function openCheckpointsStep(env: PassEnv): Promise<void> {
  for (const [memberKey, target] of env.targets) {
    const view = readPassView(env)
    const green = view?.graph.greenByMember[memberKey]
    if (
      !view ||
      !green ||
      target.kind !== 'git' ||
      view.graph.mainTreePaused ||
      !checkpointsActive(view.config) ||
      openCheckpoints(view.graph).length >= view.config.checkpoints.maxOpen ||
      !memberSettled(view.graph, memberKey)
    ) {
      continue
    }
    const { graph } = view
    const covered = new Set(graph.checkpoints.flatMap((checkpoint) => checkpoint.covers))
    const subjects = graph.tasks.filter(
      (task) =>
        task.memberKey === memberKey &&
        graph.records[task.id]?.status === 'merged' &&
        !covered.has(task.id) &&
        graph.tasks.some(
          (other) =>
            other.dependsOn.includes(task.id) && graph.records[other.id]?.status !== 'dropped'
        )
    )
    if (subjects.length === 0) {
      continue
    }
    const previous = graph.checkpoints.findLast((checkpoint) =>
      graph.tasks.some(
        (task) => checkpoint.covers.includes(task.id) && task.memberKey === memberKey
      )
    )
    try {
      await openCheckpoint(env.ctx, env.wsId, env.stageId, {
        memberKey,
        base: previous?.head ?? view.state.startingCommitByMember[memberKey] ?? green,
        head: green,
        covers: subjects.map((task) => task.id)
      })
    } catch (error) {
      emitSignal(
        env.ctx,
        env.wsId,
        'stage-session-launch-failed',
        `${env.stageId}:checkpoint:${env.ctx.now()}`,
        `Could not open a checkpoint: ${error instanceof Error ? error.message : String(error)}`,
        false
      )
    }
  }
}
