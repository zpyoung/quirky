import { validateTaskGraph } from '../../shared/fork-workstreams/pipeline-task-graph-validation'
import type {
  TaskGraphRunState,
  TaskSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  assertOrchestrator,
  resolveWorkstreamIdForCaller,
  type PipelineRuntimeContext
} from './pipeline-context'
import type { PipelineCaller } from './pipeline-stage-helpers'
import { requireTaskGraphView, taskGraphError } from './task-graph-model'

/** Resolves the workstream and current task-graph stage for an orchestrator-only op. */
export async function openOp(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  stageId: string | undefined,
  caller: PipelineCaller
) {
  const wsId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(wsId)
  assertOrchestrator(workstream, caller)
  return { wsId, workstream, ...requireTaskGraphView(workstream, stageId) }
}

export function requireSubmitted(state: {
  taskGraph?: TaskGraphRunState | null
}): TaskGraphRunState {
  if (!state.taskGraph || state.taskGraph.tasks.length === 0) {
    throw taskGraphError('graph_not_submitted', 'No task graph has been submitted for this stage.')
  }
  return state.taskGraph
}

export function assertValid(tasks: TaskSpec[], workstream: Workstream): void {
  const issues = validateTaskGraph(
    tasks,
    workstream.members.map((member) => member.workspaceKey)
  )
  if (issues.length > 0) {
    throw taskGraphError(
      'invalid_task_graph',
      `The task graph is invalid: ${issues.map((issue) => issue.message).join(' ')}`,
      'invalid_argument',
      { issues }
    )
  }
}
