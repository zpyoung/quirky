import type { PipelineRuntimeContext } from './pipeline-context'
import { runReviewFixPass } from './review-stage-fix-batch'
import { listPackets } from './review-stage-fix-env'
import { runPassInBackground, scheduleTaskGraphPass, scopedWorkerFor } from './stage-kind-runtime'

const NO_SESSION_IDS: readonly string[] = []
const returnedByStage = new WeakMap<PipelineRuntimeContext, Map<string, Set<string>>>()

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
 * Runs a fix pass for a Review stage. Every call for a stage shares one live set of returned
 * sessions, and an id stays until a later call finds its packet no longer running, so a pass that
 * fails before auditing a worker does not lose the monitor's one report of it.
 */
export async function runReviewFixPassFor(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  returnedSessionIds: readonly string[] = NO_SESSION_IDS
): Promise<void> {
  const run = ctx.deps.workstreams.get(wsId).workstream.pipelineRun
  if (run?.definition.stages.find((stage) => stage.id === stageId)?.kind !== 'review') {
    return
  }
  const review = run.stages[stageId]?.review
  const stillRunning = new Set(
    review
      ? listPackets(review).flatMap((ref) =>
          ref.packet.record.status === 'running' && ref.packet.record.sessionId !== null
            ? [ref.packet.record.sessionId]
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
  await runReviewFixPass(ctx, wsId, stageId, scopedWorkerFor(ctx), {
    returnedSessionIds: returned
  })
}

export function scheduleReviewFixPass(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  returnedSessionIds: readonly string[] = NO_SESSION_IDS
): void {
  runPassInBackground(ctx, `review fix pass for ${stageId}`, wsId, stageId, () =>
    runReviewFixPassFor(ctx, wsId, stageId, returnedSessionIds)
  )
}

/** Routes a scoped worker's end to the pass that audits it: Review fix packets or task-graph work. */
export function scheduleScopedWorkerReturn(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  sessionId: string
): void {
  const run = ctx.deps.workstreams.get(wsId).workstream.pipelineRun
  if (run?.definition.stages.find((stage) => stage.id === stageId)?.kind === 'review') {
    scheduleReviewFixPass(ctx, wsId, stageId, [sessionId])
    return
  }
  scheduleTaskGraphPass(ctx, wsId, stageId, [sessionId])
}
