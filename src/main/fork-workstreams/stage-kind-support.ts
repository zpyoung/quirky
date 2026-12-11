import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { PipelineRuntimeContext } from './pipeline-context'
import { taskGraphError } from './task-graph-model'

function usesNewStageKinds(definition: PipelineDefinition): boolean {
  return definition.stages.some((stage) => stage.kind === 'task-graph' || stage.kind === 'review')
}

/**
 * Refuses a pipeline with task-graph or review stages when the workstream's host lacks
 * `workstream-pipelines-stage-kinds.v1`. The local host always qualifies.
 */
export async function assertStageKindsSupported(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  definition: PipelineDefinition
): Promise<void> {
  if (!usesNewStageKinds(definition) || workstream.ownerHostId === LOCAL_EXECUTION_HOST_ID) {
    return
  }
  const supported = (await ctx.deps.hostSupportsStageKinds?.(workstream.ownerHostId)) ?? true
  if (!supported) {
    throw taskGraphError(
      'stage_kind_unsupported',
      `Host ${workstream.ownerHostId} cannot run task-graph or review stages; update it first.`,
      'conflict',
      { hostId: workstream.ownerHostId }
    )
  }
}
