import type { FixPacketSpec } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { bindFixSessions, planFixDispatch } from './fix-packet-launch'
import { submitFixPackets } from './lens-round'
import { requireRound, type RoundSelector } from './lens-round-locate'
import {
  assertOrchestrator,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  type PipelineRuntimeContext
} from './pipeline-context'
import type { PipelineCaller } from './pipeline-stage-helpers'
import { scheduleReviewFixPass } from './review-stage-fix-schedule'
import { scheduleTaskGraphPass, scopedWorkerFor } from './stage-kind-runtime'

export type SubmitFixPacketsParams = RoundSelector & { stageId?: string; packets: FixPacketSpec[] }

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
