import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { recordLensReport, relaunchLens, submitRulings, type vetoRuling } from './lens-round'
import type { PipelineRuntimeContext } from './pipeline-context'
import type { PipelineCaller } from './pipeline-stage-helpers'
import { scheduleReviewEvaluation } from './stage-kind-settle'
import { scheduleTaskGraphPass, stageKindSeams } from './stage-kind-runtime'
import { amendTaskGraph, recordRework, submitTaskGraph, taskAction } from './task-graph-ops'

export type SubmitTaskGraphParams = Parameters<typeof submitTaskGraph>[2]
export type AmendTaskGraphParams = Parameters<typeof amendTaskGraph>[2]
export type TaskActionParams = Parameters<typeof taskAction>[2]
export type RecordReworkParams = Parameters<typeof recordRework>[2]
export type RecordLensReportParams = Parameters<typeof recordLensReport>[2]
export type RelaunchLensParams = Parameters<typeof relaunchLens>[2]
export type SubmitRulingsParams = Parameters<typeof submitRulings>[2]
export type VetoRulingParams = Parameters<typeof vetoRuling>[2]

function stageIdOf(updated: Workstream, stageId: string | undefined): string | null {
  return stageId ?? updated.pipelineRun?.currentStageId ?? null
}

/** Runs a task-graph pass once the op's change is stored; a no-op for other stage kinds. */
function passAfter(
  ctx: PipelineRuntimeContext,
  updated: Workstream,
  stageId: string | undefined
): Workstream {
  const target = stageIdOf(updated, stageId)
  if (target !== null) {
    scheduleTaskGraphPass(ctx, updated.id, target)
  }
  return updated
}

export async function submitTaskGraphAndRun(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: SubmitTaskGraphParams,
  caller: PipelineCaller
): Promise<Workstream> {
  return passAfter(ctx, await submitTaskGraph(ctx, id, params, caller), params.stageId)
}

export async function amendTaskGraphAndRun(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: AmendTaskGraphParams,
  caller: PipelineCaller
): Promise<Workstream> {
  const updated = await amendTaskGraph(ctx, id, params, caller, stageKindSeams(ctx).taskGraphEngine)
  return passAfter(ctx, updated, params.stageId)
}

export async function taskActionAndRun(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: TaskActionParams,
  caller: PipelineCaller
): Promise<Workstream> {
  const updated = await taskAction(ctx, id, params, caller, stageKindSeams(ctx).taskGraphEngine)
  return passAfter(ctx, updated, params.stageId)
}

export async function recordReworkAndRun(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: RecordReworkParams,
  caller: PipelineCaller
): Promise<Workstream> {
  return passAfter(ctx, await recordRework(ctx, id, params, caller), params.stageId)
}

export async function recordLensReportAndRun(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: RecordLensReportParams,
  caller: PipelineCaller
): Promise<Workstream> {
  return passAfter(ctx, await recordLensReport(ctx, id, params, caller), params.stageId)
}

export async function relaunchLensAndRun(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: RelaunchLensParams,
  caller: PipelineCaller
): Promise<Workstream> {
  return passAfter(ctx, await relaunchLens(ctx, id, params, caller), params.stageId)
}

/** Rulings may close a checkpoint (task graph) or leave a Review round nothing to fix (review). */
export async function submitRulingsAndRun(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: SubmitRulingsParams,
  caller: PipelineCaller
): Promise<Workstream> {
  const updated = await submitRulings(ctx, id, params, caller)
  const stageId = stageIdOf(updated, params.stageId)
  if (stageId !== null) {
    scheduleReviewEvaluation(ctx, updated.id, stageId)
  }
  return passAfter(ctx, updated, params.stageId)
}
