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
  type MemberTarget,
  type PassEnv,
  type PassView,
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

const DEAD_PACKET_STATUSES: ReadonlySet<string> = new Set(['stopped', 'dropped', 'superseded'])

type RoundRecord = NonNullable<CheckpointRecord['round']>

/** Starts the checkpoint lenses' round; it fails if the checkpoint already stores one. */
async function startCheckpointRound(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  checkpoint: Pick<CheckpointRecord, 'id' | 'base' | 'head' | 'covers'>,
  target: MemberTarget
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const { state, config } = requireTaskGraphView(workstream, stageId)
  const graph = state.taskGraph
  const criteria = (graph?.tasks ?? [])
    .filter((task) => checkpoint.covers.includes(task.id))
    .map(
      (task) =>
        `${task.id} ${task.title}\n${task.contract}\nAcceptance:\n${task.acceptance.map((c) => `- ${c}`).join('\n')}`
    )
    .join('\n\n')
  const index = graph?.checkpoints.findIndex((entry) => entry.id === checkpoint.id) ?? -1
  await startLensRound(ctx, {
    wsId,
    stageId,
    lenses: config.checkpoints.lenses,
    round: index === -1 ? 1 : index + 1,
    mode: 'full',
    rangeBase: checkpoint.base,
    rangeHead: checkpoint.head,
    depth: 'standard',
    criteria,
    owner: 'checkpoint',
    checkpointId: checkpoint.id,
    member: target.member,
    memberPath: target.path,
    persist: (draftState, record) => {
      const stored = draftState.taskGraph?.checkpoints.find((entry) => entry.id === checkpoint.id)
      if (!stored || stored.round !== null) {
        throw taskGraphError('checkpoint_not_open', `Checkpoint "${checkpoint.id}" has a round.`)
      }
      stored.round = record
      stored.status = 'reviewing'
    }
  })
}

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
  const { run, state } = requireTaskGraphView(workstream, stageId)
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
  const holds = graph.tasks
    .filter((task) => task.dependsOn.some((dep) => window.covers.includes(dep)))
    .filter((task) => {
      const status = graph.records[task.id]?.status
      return status !== undefined && status !== 'merged' && status !== 'dropped'
    })
    .map((task) => task.id)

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
    await startCheckpointRound(
      ctx,
      wsId,
      stageId,
      { id, base: window.base, head: window.head, covers: window.covers },
      target
    )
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

function acceptedFindingIds(view: PassView, round: RoundRecord): string[] {
  const findingIds = new Set(
    Object.values(round.lenses).flatMap(
      (lens) => lens.report?.findings.map((finding) => finding.id) ?? []
    )
  )
  return (view.workstream.rulingsLedger ?? [])
    .filter((entry) => findingIds.has(entry.finding.id) && needsFixPacket(entry))
    .map((entry) => entry.finding.id)
}

function coveredBy(round: RoundRecord, keep: (status: string) => boolean): Set<string> {
  return new Set(
    round.fixPackets
      .filter((packet) => keep(packet.record.status))
      .flatMap((packet) => packet.findingIds)
  )
}

const isMerged = (status: string): boolean => status === 'merged'
const isDead = (status: string): boolean => DEAD_PACKET_STATUSES.has(status)

/** Accepted findings whose every fix packet ended without merging, so a new packet must cover them. */
function findingsWithoutLivePacket(view: PassView, round: RoundRecord): string[] {
  const merged = coveredBy(round, isMerged)
  const dead = coveredBy(round, isDead)
  const live = coveredBy(round, (status) => !isMerged(status) && !isDead(status))
  return acceptedFindingIds(view, round).filter(
    (id) => dead.has(id) && !merged.has(id) && !live.has(id)
  )
}

function closable(env: PassEnv, checkpoint: CheckpointRecord): boolean {
  const view = readPassView(env)
  const round = checkpoint.round
  if (!view || !round) {
    return false
  }
  if (!Object.values(round.lenses).every((lens) => lens.status === 'reported')) {
    return false
  }
  const merged = coveredBy(round, isMerged)
  const memberKey = view.graph.tasks.find((task) => task.id === checkpoint.covers[0])?.memberKey
  const hasFindings = Object.values(round.lenses).some(
    (lens) => (lens.report?.findings.length ?? 0) > 0
  )
  return (
    (!hasFindings || round.rulingsComplete) &&
    acceptedFindingIds(view, round).every((id) => merged.has(id)) &&
    round.fixPackets.every(
      (packet) => isMerged(packet.record.status) || isDead(packet.record.status)
    ) &&
    (memberKey === undefined || memberSettled(view.graph, memberKey))
  )
}

/** Restarts the lens round of a checkpoint that was stored but never got one, for example after a crash. */
async function resumeRoundlessCheckpoint(
  env: PassEnv,
  checkpoint: CheckpointRecord
): Promise<void> {
  const view = readPassView(env)
  const memberKey = view?.graph.tasks.find((task) => task.id === checkpoint.covers[0])?.memberKey
  const target = memberKey === undefined ? undefined : env.targets.get(memberKey)
  if (target?.kind !== 'git') {
    return
  }
  try {
    await startCheckpointRound(env.ctx, env.wsId, env.stageId, checkpoint, target)
  } catch (error) {
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-session-launch-failed',
      `${env.stageId}:${checkpoint.id}:round:${env.ctx.now()}`,
      `Could not start the lens round of checkpoint ${checkpoint.id}: ${error instanceof Error ? error.message : String(error)}`,
      false
    )
  }
}

/**
 * Syncs each open checkpoint's status with its round, and closes those whose accepted findings are
 * all covered by merged fix packets. A checkpoint whose packet stopped stays 'blocked', holds
 * included, and wakes the orchestrator with 'stage-task-stopped' so it can cover the finding again.
 */
export async function advanceCheckpoints(env: PassEnv): Promise<void> {
  const first = readPassView(env)
  if (!first) {
    return
  }
  for (const { id } of openCheckpoints(first.graph)) {
    const view = readPassView(env)
    const checkpoint = view?.graph.checkpoints.find((entry) => entry.id === id)
    const round = checkpoint?.round
    if (!view || !checkpoint) {
      continue
    }
    if (!round) {
      await resumeRoundlessCheckpoint(env, checkpoint)
      continue
    }
    const lensBlocked = Object.values(round.lenses).some((lens) => lens.status === 'blocked')
    const stranded = findingsWithoutLivePacket(view, round)
    const blocked = lensBlocked || stranded.length > 0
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
      if (stranded.length > 0) {
        emitSignal(
          env.ctx,
          env.wsId,
          'stage-task-stopped',
          `${env.stageId}:${id}:stranded:${stranded.join(',')}`,
          `Checkpoint ${id} is blocked: no merged or live fix packet covers ${stranded.join(', ')}`,
          false
        )
      }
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
