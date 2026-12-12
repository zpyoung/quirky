import type { TaskGraphRunState } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import type { PipelineCaller } from './pipeline-stage-helpers'
import { nowIso, pushActivity } from './task-graph-engine'
import { openOp, requireSubmitted } from './task-graph-op-guards'
import {
  requireDraftGraph,
  requireTaskGraphView,
  taskGraphError,
  touchRun,
  transitiveDependents
} from './task-graph-model'

export function dropWithDependents(
  draft: Workstream,
  graph: TaskGraphRunState,
  roots: string[],
  reason: string,
  at: string
): string[] {
  const ids = [...roots, ...transitiveDependents(graph.tasks, roots, 'dependency')]
  const sessions: string[] = []
  for (const taskId of ids) {
    const record = graph.records[taskId]
    if (record && record.status !== 'merged' && record.status !== 'dropped') {
      if (record.status === 'running' && record.sessionId) {
        sessions.push(record.sessionId)
      }
      graph.records[taskId] = {
        ...record,
        status: 'dropped',
        stopReason: reason,
        heldBy: [],
        waitingForSlotSince: null
      }
    }
  }
  pushActivity(
    draft,
    'stage-task-stopped',
    `Dropped ${ids.join(', ')}: ${reason}`,
    roots.join(','),
    at
  )
  return sessions
}

export async function stopSessions(
  ctx: PipelineRuntimeContext,
  sessionIds: string[]
): Promise<void> {
  for (const sessionId of sessionIds) {
    await ctx.deps.stopSession(sessionId).catch(() => undefined)
  }
}

/** Records the orchestrator's contract-based rework ruling: supersede a held dependent at close. */
export async function recordRework(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: {
    stageId?: string
    checkpointId: string
    taskId: string
    supersede: true
    reason: string
  },
  caller: PipelineCaller
): Promise<Workstream> {
  const { wsId, run, stage, state } = await openOp(ctx, id, params.stageId, caller)
  const graph = requireSubmitted(state)
  const checkpoint = graph.checkpoints.find((entry) => entry.id === params.checkpointId)
  if (!checkpoint) {
    throw taskGraphError(
      'checkpoint_not_found',
      `No checkpoint "${params.checkpointId}".`,
      'not_found'
    )
  }
  if (checkpoint.status === 'closed') {
    throw taskGraphError('checkpoint_not_open', `Checkpoint "${checkpoint.id}" is already closed.`)
  }
  const status = graph.records[params.taskId]?.status
  if (status === undefined) {
    throw taskGraphError('task_not_found', `No task "${params.taskId}".`, 'not_found')
  }
  if (status === 'merged' || status === 'dropped') {
    throw taskGraphError(
      'task_not_pending',
      `Task "${params.taskId}" is ${status}; it cannot be reworked.`
    )
  }
  return ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftGraph = requireDraftGraph(draft, run.id, stage.id)
    const record = draftGraph.records[params.taskId]
    const open = draftGraph.checkpoints.find((entry) => entry.id === params.checkpointId)
    if (!record || !open || open.status === 'closed') {
      throw taskGraphError(
        'checkpoint_not_open',
        `Checkpoint "${params.checkpointId}" is not open.`
      )
    }
    record.reworkRulings = record.reworkRulings.filter(
      (r) => r.checkpointId !== params.checkpointId
    )
    record.reworkRulings.push({
      checkpointId: params.checkpointId,
      ruling: 'supersede',
      reason: params.reason,
      by: 'orchestrator'
    })
    touchRun(draft, nowIso(ctx))
  })
}

/**
 * Applies the answer to a 'stage-stalled' decision: 'drop' drops every stopped task and its
 * dependents; 'retry' wakes the orchestrator to re-plan. 'stop' is handled by the decision outcome.
 */
export async function applyStalledSettlement(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  optionId: string
): Promise<void> {
  if (optionId === 'retry') {
    emitSignal(
      ctx,
      wsId,
      'stage-decision-settled',
      `${stageId}:stalled-retry:${ctx.now()}`,
      'The stalled stage was sent back: revise the plan (amend, widen or redispatch) so tasks can run',
      false
    )
    return
  }
  if (optionId !== 'drop') {
    return
  }
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const { run, state } = requireTaskGraphView(workstream, stageId)
  const stopped =
    state.taskGraph?.tasks
      .filter((task) => state.taskGraph?.records[task.id]?.status === 'stopped')
      .map((task) => task.id) ?? []
  if (stopped.length === 0) {
    return
  }
  let sessions: string[] = []
  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    sessions = dropWithDependents(
      draft,
      requireDraftGraph(draft, run.id, stageId),
      stopped,
      'dropped by the stalled-stage decision',
      nowIso(ctx)
    )
  })
  await stopSessions(ctx, sessions)
}
