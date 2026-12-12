import { createUlid, emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import type { ReviewStageDeps } from './review-stage-ops'
import { createScopedWorker, type ScopedWorker } from './scoped-worker'
import type { TaskGraphEngine } from './task-graph-engine'
import { listWorkItems, taskGraphError } from './task-graph-model'
import { runPass } from './task-graph-scheduler'

/** Test seams for the three things the stage kinds reach outside the process for. */
export type StageKindSeams = {
  scopedWorker?: ScopedWorker
  taskGraphEngine?: Partial<TaskGraphEngine>
  review?: ReviewStageDeps
  /** Wait before a failed background pass is retried; tests shorten it. */
  retryDelayMs?: number
}

const NO_SEAMS: StageKindSeams = {}
const NO_SESSION_IDS: readonly string[] = []
const PASS_RETRY_DELAY_MS = 2_000

const seamsByContext = new WeakMap<PipelineRuntimeContext, StageKindSeams>()
const workersByContext = new WeakMap<PipelineRuntimeContext, ScopedWorker>()
const returnedByStage = new WeakMap<PipelineRuntimeContext, Map<string, Set<string>>>()
const backgroundByContext = new WeakMap<PipelineRuntimeContext, Set<Promise<void>>>()

export function installStageKindSeams(ctx: PipelineRuntimeContext, seams: StageKindSeams): void {
  seamsByContext.set(ctx, seams)
  workersByContext.delete(ctx)
}

export function stageKindSeams(ctx: PipelineRuntimeContext): StageKindSeams {
  return seamsByContext.get(ctx) ?? NO_SEAMS
}

/** The one ScopedWorker of this runtime, built from the same launcher the stages use. */
export function scopedWorkerFor(ctx: PipelineRuntimeContext): ScopedWorker {
  const existing = stageKindSeams(ctx).scopedWorker ?? workersByContext.get(ctx)
  if (existing) {
    return existing
  }
  const { userDataDir, launchWorker } = ctx.deps
  if (userDataDir === undefined) {
    throw taskGraphError(
      'scoped_worker_unavailable',
      'Scoped workers need the user data directory, which this host did not provide.'
    )
  }
  const worker = createScopedWorker({
    launchWorker,
    userDataDir,
    now: () => new Date(ctx.now()),
    newId: () => createUlid(ctx.now())
  })
  workersByContext.set(ctx, worker)
  return worker
}

/** Runs work after the current call returns; a failure is logged, never thrown into the caller. */
export function runInBackground(
  ctx: PipelineRuntimeContext,
  label: string,
  work: () => Promise<void>
): void {
  const tracked = backgroundByContext.get(ctx) ?? new Set<Promise<void>>()
  backgroundByContext.set(ctx, tracked)
  const promise: Promise<void> = work()
    .catch((error: unknown) => {
      console.warn(`[pipelines] ${label} failed`, error)
    })
    .finally(() => {
      tracked.delete(promise)
    })
  tracked.add(promise)
}

/**
 * Runs a stage pass in the background and retries it once after a short delay, because a pass that
 * throws leaves nothing else to wake the stage. A second failure wakes the orchestrator.
 */
export function runPassInBackground(
  ctx: PipelineRuntimeContext,
  label: string,
  wsId: string,
  stageId: string,
  work: () => Promise<void>
): void {
  runInBackground(ctx, label, async () => {
    try {
      await work()
      return
    } catch (error) {
      console.warn(`[pipelines] ${label} failed, retrying`, error)
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, stageKindSeams(ctx).retryDelayMs ?? PASS_RETRY_DELAY_MS)
    })
    try {
      await work()
    } catch (error) {
      emitSignal(
        ctx,
        wsId,
        'stage-gate-failed',
        `${stageId}:pass-failed:${ctx.now()}`,
        `${label} failed twice: ${error instanceof Error ? error.message : String(error)}`,
        false
      )
    }
  })
}

/** Resolves once every background stage job started so far, and any they start, has finished. */
export async function settleStageKindWork(ctx: PipelineRuntimeContext): Promise<void> {
  const tracked = backgroundByContext.get(ctx)
  while (tracked && tracked.size > 0) {
    await Promise.all(tracked)
  }
}

function returnedSetFor(ctx: PipelineRuntimeContext, key: string): Set<string> {
  const byStage = returnedByStage.get(ctx) ?? new Map<string, Set<string>>()
  returnedByStage.set(ctx, byStage)
  const existing = byStage.get(key)
  if (existing) {
    return existing
  }
  const created = new Set<string>()
  byStage.set(key, created)
  return created
}

/**
 * Runs a scheduling pass for a task-graph stage. Every call for a stage shares one live set of
 * returned sessions, because a call that queues behind a running pass reuses that pass's options.
 * An id stays until a later call finds its record no longer running, so a pass that fails before
 * auditing a worker does not lose the monitor's one report of it.
 */
export async function runTaskGraphPass(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  returnedSessionIds: readonly string[] = NO_SESSION_IDS
): Promise<void> {
  const run = ctx.deps.workstreams.get(wsId).workstream.pipelineRun
  if (run?.definition.stages.find((stage) => stage.id === stageId)?.kind !== 'task-graph') {
    return
  }
  const graph = run.stages[stageId]?.taskGraph
  const stillRunning = new Set(
    graph
      ? listWorkItems(graph).flatMap((item) =>
          item.record.status === 'running' && item.record.sessionId !== null
            ? [item.record.sessionId]
            : []
        )
      : []
  )
  const returned = returnedSetFor(ctx, `${wsId}:${stageId}`)
  for (const sessionId of returned) {
    if (!stillRunning.has(sessionId)) {
      returned.delete(sessionId)
    }
  }
  for (const sessionId of returnedSessionIds) {
    returned.add(sessionId)
  }
  const engine = stageKindSeams(ctx).taskGraphEngine
  await runPass(ctx, wsId, stageId, scopedWorkerFor(ctx), {
    returnedSessionIds: returned,
    ...(engine ? { engine } : {})
  })
}

export function scheduleTaskGraphPass(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  returnedSessionIds: readonly string[] = NO_SESSION_IDS
): void {
  runPassInBackground(ctx, `task-graph pass for ${stageId}`, wsId, stageId, () =>
    runTaskGraphPass(ctx, wsId, stageId, returnedSessionIds)
  )
}
