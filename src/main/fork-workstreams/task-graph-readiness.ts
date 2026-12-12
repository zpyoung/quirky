import type {
  TaskGraphRunState,
  TaskGraphStageConfig,
  TaskSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { checkpointsActive, downstreamLengths, isDone } from './task-graph-model'

/** A member whose integration head equals its green commit has no merge awaiting its gate. */
export function memberSettled(graph: TaskGraphRunState, memberKey: string): boolean {
  return graph.greenByMember[memberKey] === graph.integrationHeadByMember[memberKey]
}

function satisfied(graph: TaskGraphRunState, depId: string, edge: 'dependency' | 'ordering') {
  const record = graph.records[depId]
  const spec = graph.tasks.find((task) => task.id === depId)
  if (!record || !spec) {
    return false
  }
  if (record.status === 'dropped') {
    return edge === 'ordering'
  }
  return (
    isDone(record) &&
    (record.degraded === 'folder' ||
      record.degraded === 'remote-serial' ||
      memberSettled(graph, spec.memberKey))
  )
}

/**
 * Pending tasks whose dependencies and ordering predecessors have merged into green, longest
 * downstream chain first, then plan order. File locks and the width are the caller's concern.
 */
export function readyTasks(graph: TaskGraphRunState): TaskSpec[] {
  const lengths = downstreamLengths(graph.tasks)
  return graph.tasks
    .map((task, index) => ({ task, index }))
    .filter(
      ({ task }) =>
        graph.records[task.id]?.status === 'pending' &&
        task.dependsOn.every((dep) => satisfied(graph, dep, 'dependency')) &&
        task.orderAfter.every((dep) => satisfied(graph, dep, 'ordering'))
    )
    .toSorted(
      (a, b) => (lengths.get(b.task.id) ?? 0) - (lengths.get(a.task.id) ?? 0) || a.index - b.index
    )
    .map(({ task }) => task)
}

/** Every dependency has closed its checkpoint, and no rework ruling or open hold remains. */
export function isMergeable(
  graph: TaskGraphRunState,
  config: TaskGraphStageConfig,
  task: TaskSpec
): boolean {
  const record = graph.records[task.id]
  if (!record || record.status !== 'accepted' || record.degraded !== null) {
    return false
  }
  if (record.heldBy.length > 0 || record.reworkRulings.some((r) => r.ruling !== 'merge-as-is')) {
    return false
  }
  if (!checkpointsActive(config)) {
    return true
  }
  return task.dependsOn.every((dep) => {
    const depRecord = graph.records[dep]
    return (
      depRecord?.degraded === 'folder' ||
      depRecord?.degraded === 'remote-serial' ||
      graph.checkpoints.some(
        (checkpoint) => checkpoint.status === 'closed' && checkpoint.covers.includes(dep)
      )
    )
  })
}

export function remainingTasks(graph: TaskGraphRunState): TaskSpec[] {
  return graph.tasks.filter((task) => {
    const record = graph.records[task.id]
    return record !== undefined && record.status !== 'dropped' && !isDone(record)
  })
}

export function allTasksDone(graph: TaskGraphRunState): boolean {
  const live = graph.tasks.filter((task) => graph.records[task.id]?.status !== 'dropped')
  return live.length > 0 && remainingTasks(graph).length === 0
}
