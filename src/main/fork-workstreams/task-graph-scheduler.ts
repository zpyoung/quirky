import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import { launchPendingFixPackets } from './fix-packet-launch'
import type { PipelineRuntimeContext } from './pipeline-context'
import { buildStageDecisionQuestion, findUnsettledStageDecision } from './pipeline-stage-helpers'
import type { ScopedWorker } from './scoped-worker'
import { advanceCheckpoints, openCheckpointsStep } from './task-graph-checkpoints'
import { cleanupStaleRecords, dispatchStep } from './task-graph-dispatch'
import {
  NO_PASS_OPTIONS,
  readPassView,
  resolveEngine,
  resolveMemberTargets,
  type PassEnv,
  type TaskGraphPassOptions
} from './task-graph-engine'
import { evaluateReturned } from './task-graph-evaluate'
import { finalGateStep } from './task-graph-final'
import { gateStep, mergeStep, refreshMainTreePause } from './task-graph-merge'
import { listWorkItems, lockedPaths, openCheckpoints } from './task-graph-model'
import { isMergeable, memberSettled, readyTasks, remainingTasks } from './task-graph-readiness'

type PassSlot = { pending: TaskGraphPassOptions | null; done: Promise<void> }

const NO_RETURNED_SESSIONS: ReadonlySet<string> = new Set()
const slotsByContext = new WeakMap<PipelineRuntimeContext, Map<string, PassSlot>>()

/** Union of returned sessions; the later engine override wins. */
function mergePassOptions(
  earlier: TaskGraphPassOptions,
  later: TaskGraphPassOptions
): TaskGraphPassOptions {
  const returned = new Set(earlier.returnedSessionIds)
  for (const sessionId of later.returnedSessionIds ?? []) {
    returned.add(sessionId)
  }
  const engine = later.engine ?? earlier.engine
  return { returnedSessionIds: returned, ...(engine ? { engine } : {}) }
}

function takePending(slot: PassSlot): TaskGraphPassOptions | null {
  const { pending } = slot
  slot.pending = null
  return pending
}

/** Files `stage-stalled` once nothing is running, ready, mergeable, gating or under review. */
async function stallStep(env: PassEnv): Promise<void> {
  const view = readPassView(env)
  if (!view) {
    return
  }
  const { graph, config, workstream, run, stage, state } = view
  const paused = graph.mainTreePaused
  const items = listWorkItems(graph)
  const locks = lockedPaths(graph)
  const lastGate = (memberKey: string) =>
    graph.gates.findLast(
      (gate) =>
        gate.memberKey === memberKey &&
        gate.head === graph.integrationHeadByMember[memberKey] &&
        gate.kind !== 'final'
    )
  const redMembers = Object.keys(graph.integrationHeadByMember).filter(
    (memberKey) => !memberSettled(graph, memberKey) && lastGate(memberKey)?.result === 'failed'
  )
  const finalFailed = graph.gates.some(
    (gate) =>
      gate.kind === 'final' &&
      gate.result === 'failed' &&
      gate.head === graph.integrationHeadByMember[gate.memberKey]
  )
  if (remainingTasks(graph).length === 0 && redMembers.length === 0 && !finalFailed) {
    return
  }
  const canProgress =
    items.some((item) => item.record.status === 'running') ||
    openCheckpoints(graph).length > 0 ||
    (!paused &&
      (readyTasks(graph).some(
        (task) =>
          env.targets.has(task.memberKey) && !task.scopeFiles.some((path) => locks.has(path))
      ) ||
        items.some(
          (item) =>
            item.kind === 'fix' &&
            item.record.status === 'pending' &&
            env.targets.has(item.memberKey)
        ) ||
        items.some((item) => {
          const task = graph.tasks.find((candidate) => candidate.id === item.key)
          return (
            item.record.status === 'accepted' &&
            item.record.degraded === null &&
            memberSettled(graph, item.memberKey) &&
            (item.kind === 'fix' || (task !== undefined && isMergeable(graph, config, task)))
          )
        }) ||
        Object.keys(graph.integrationHeadByMember).some(
          (memberKey) =>
            !memberSettled(graph, memberKey) && lastGate(memberKey)?.result !== 'failed'
        )))
  if (canProgress || findUnsettledStageDecision(workstream, run.id, stage.id, 'stage-stalled')) {
    return
  }
  const stopped = graph.tasks.filter((task) => graph.records[task.id]?.status === 'stopped')
  const reason =
    stopped.length > 0
      ? `Nothing can run. ${stopped.map((task) => task.id).join(', ')} stopped and ${remainingTasks(graph).length - stopped.length} other tasks remain.`
      : redMembers.length > 0 || finalFailed
        ? 'Nothing can run: a gate is red and nothing can merge onto it.'
        : 'Nothing can run and no task is stopped; the main tree is holding the stage.'
  await env.ctx.deps.decisions.fileForPipeline(env.wsId, {
    question: buildStageDecisionQuestion({ kind: 'stage-stalled', stage, state, reason }),
    options: optionsForStageDecision('stage-stalled'),
    stage: {
      kind: 'stage-stalled',
      pipelineRunId: run.id,
      stageId: stage.id,
      round: null,
      sessionId: null,
      skill: null,
      degradedFrom: [],
      memberKeys: Array.from(env.targets.keys())
    }
  })
}

async function passOnce(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  worker: ScopedWorker,
  options: TaskGraphPassOptions
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const run = workstream.pipelineRun
  if (!run || run.status !== 'running' || run.currentStageId !== stageId) {
    return
  }
  const env: PassEnv = {
    ctx,
    wsId,
    stageId,
    runId: run.id,
    worker,
    engine: resolveEngine(options.engine),
    targets: await resolveMemberTargets(ctx, workstream),
    returnedSessionIds: options.returnedSessionIds ?? NO_RETURNED_SESSIONS
  }
  const view = readPassView(env)
  if (!view || view.graph.approval === 'pending' || view.graph.tasks.length === 0) {
    return
  }
  await refreshMainTreePause(env)
  await cleanupStaleRecords(env)
  await evaluateReturned(env)
  await mergeStep(env)
  await gateStep(env)
  await advanceCheckpoints(env)
  await openCheckpointsStep(env)
  await dispatchStep(env)
  await launchPendingFixPackets(ctx, wsId, stageId, worker)
  await finalGateStep(env)
  await stallStep(env)
}

/**
 * One scheduling pass for a task-graph stage: audit returned work, merge, gate, run checkpoints,
 * dispatch, then the final gate or the stall rule. Passes for one stage never overlap; a call that
 * arrives mid-pass queues exactly one more pass, with its options merged into any already queued,
 * and resolves when that pass finishes.
 */
export async function runPass(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  worker: ScopedWorker,
  options: TaskGraphPassOptions = NO_PASS_OPTIONS
): Promise<void> {
  const slots = slotsByContext.get(ctx) ?? new Map<string, PassSlot>()
  slotsByContext.set(ctx, slots)
  const key = `${wsId}:${stageId}`
  const queued = slots.get(key)
  if (queued) {
    queued.pending = queued.pending ? mergePassOptions(queued.pending, options) : options
    await queued.done
    return
  }
  const slot: PassSlot = { pending: null, done: Promise.resolve() }
  slots.set(key, slot)
  slot.done = (async () => {
    try {
      let next: TaskGraphPassOptions | null = options
      while (next) {
        await passOnce(ctx, wsId, stageId, worker, next)
        next = takePending(slot)
      }
    } finally {
      slots.delete(key)
    }
  })()
  await slot.done
}
