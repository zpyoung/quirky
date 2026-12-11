import type {
  CheckpointRecord,
  TaskGraphRunState,
  TaskGraphStageConfig,
  TaskRunRecord,
  TaskSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { StableErrorCode } from '../../shared/public-rpc/error-contract'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { findStageAndState } from './pipeline-stage-helpers'

/** Refusal with the wire shape of `workstreamError`, for reasons not yet in WORKSTREAM_ERROR_CODES. */
export function taskGraphError(
  reason: string,
  message: string,
  code: StableErrorCode = 'conflict',
  data?: Record<string, unknown>
): PublicRpcError {
  return new PublicRpcError(code, reason, [], data, message)
}

export type TaskGraphView = {
  run: PipelineRun
  stage: PipelineStage
  state: StageRunState
  config: TaskGraphStageConfig
}

export function touchRun(draft: Workstream, at: string): void {
  if (draft.pipelineRun) {
    draft.pipelineRun.updatedAt = at
  }
}

export function newTaskRecord(): TaskRunRecord {
  return {
    status: 'pending',
    attempt: 0,
    base: null,
    headAtDispatch: null,
    worktreePath: null,
    branch: null,
    sessionId: null,
    treeHash: null,
    commit: null,
    mergeCommit: null,
    heldBy: [],
    stopReason: null,
    reworkRulings: [],
    waitingForSlotSince: null,
    degraded: null
  }
}

export function newTaskGraphState(): TaskGraphRunState {
  return {
    tasks: [],
    revision: 0,
    amendments: [],
    records: {},
    greenByMember: {},
    integrationHeadByMember: {},
    gates: [],
    checkpoints: [],
    approval: 'not-required',
    mainTreePaused: false
  }
}

/** The current task-graph stage an op acts on, refused with the task-graph contract codes. */
export function requireTaskGraphView(
  workstream: Workstream,
  stageId: string | undefined
): TaskGraphView {
  const run = workstream.pipelineRun
  if (workstream.archivedAt !== null || !run || run.status !== 'running') {
    throw taskGraphError('stage_not_active', 'The workstream has no running pipeline stage.')
  }
  const targetId = stageId ?? run.currentStageId
  const found = targetId === null ? null : findStageAndState(run, targetId)
  if (!found || run.currentStageId !== found.stage.id) {
    throw taskGraphError('stage_not_active', 'That stage is not the current stage.')
  }
  const config = found.stage.taskGraph
  if (found.stage.kind !== 'task-graph' || !config) {
    throw taskGraphError('wrong_stage_kind', `Stage "${found.stage.id}" is not a task-graph stage.`)
  }
  return { run, stage: found.stage, state: found.state, config }
}

/** Re-validates the run and stage inside a mutate; the graph slot is created by submit only. */
export function requireDraftStageState(
  draft: Workstream,
  runId: string,
  stageId: string
): StageRunState {
  const run = draft.pipelineRun
  if (!run || run.id !== runId) {
    throw taskGraphError('pipeline_run_changed', 'The pipeline run changed during this operation.')
  }
  const state = run.stages[stageId]
  if (run.status !== 'running' || run.currentStageId !== stageId || !state) {
    throw taskGraphError('stage_not_active', `Stage "${stageId}" is no longer the current stage.`)
  }
  return state
}

export function requireDraftGraph(
  draft: Workstream,
  runId: string,
  stageId: string
): TaskGraphRunState {
  const graph = requireDraftStageState(draft, runId, stageId).taskGraph
  if (!graph) {
    throw taskGraphError('stage_not_active', 'The stage has no submitted task graph.')
  }
  return graph
}

export type WorkItem = {
  key: string
  kind: 'task' | 'fix'
  memberKey: string
  scopeFiles: string[]
  acceptance: string[]
  contract: string
  checkpointId: string | null
  packetId: string | null
  record: TaskRunRecord
}

export function fixItemKey(checkpoint: CheckpointRecord, packetId: string): string {
  return `${checkpoint.id}-r${checkpoint.round?.round ?? 0}-${packetId}`
}

/** Tasks in plan order, then checkpoint fix packets: every scoped-worker record of the stage. */
export function listWorkItems(graph: TaskGraphRunState): WorkItem[] {
  const items: WorkItem[] = []
  for (const task of graph.tasks) {
    const record = graph.records[task.id]
    if (record) {
      items.push({
        key: task.id,
        kind: 'task',
        memberKey: task.memberKey,
        scopeFiles: task.scopeFiles,
        acceptance: task.acceptance,
        contract: task.contract,
        checkpointId: null,
        packetId: null,
        record
      })
    }
  }
  for (const checkpoint of graph.checkpoints) {
    for (const packet of checkpoint.round?.fixPackets ?? []) {
      items.push({
        key: fixItemKey(checkpoint, packet.id),
        kind: 'fix',
        memberKey: packet.memberKey,
        scopeFiles: packet.scopeFiles,
        acceptance: packet.acceptance,
        contract: packet.brief,
        checkpointId: checkpoint.id,
        packetId: packet.id,
        record: packet.record
      })
    }
  }
  return items
}

export function findWorkItem(graph: TaskGraphRunState, key: string): WorkItem | undefined {
  return listWorkItems(graph).find((item) => item.key === key)
}

export function writeRecord(
  graph: TaskGraphRunState,
  item: Pick<WorkItem, 'key' | 'kind' | 'checkpointId' | 'packetId'>,
  record: TaskRunRecord
): void {
  if (item.kind === 'task') {
    graph.records[item.key] = record
    return
  }
  const packet = graph.checkpoints
    .find((checkpoint) => checkpoint.id === item.checkpointId)
    ?.round?.fixPackets.find((candidate) => candidate.id === item.packetId)
  if (packet) {
    packet.record = record
  }
}

export function isDone(record: TaskRunRecord): boolean {
  return (
    record.status === 'merged' || (record.degraded === 'folder' && record.status === 'accepted')
  )
}

/** Running work, and accepted work still waiting to merge, hold their files. */
export function lockedPaths(
  graph: TaskGraphRunState,
  ignore?: (item: WorkItem) => boolean
): Set<string> {
  const locked = new Set<string>()
  for (const item of listWorkItems(graph)) {
    const holds =
      item.record.status === 'running' ||
      (item.record.status === 'accepted' && item.record.degraded === null)
    if (holds && !ignore?.(item)) {
      for (const path of item.scopeFiles) {
        locked.add(path)
      }
    }
  }
  return locked
}

export function checkpointsActive(config: TaskGraphStageConfig): boolean {
  return config.checkpoints.enabled && config.checkpoints.lenses.length > 0
}

export function openCheckpoints(graph: TaskGraphRunState): CheckpointRecord[] {
  return graph.checkpoints.filter((checkpoint) => checkpoint.status !== 'closed')
}

/** Tasks that name any of `roots` in `dependsOn` (and `orderAfter` with `edges: 'any'`), transitively. */
export function transitiveDependents(
  tasks: readonly TaskSpec[],
  roots: Iterable<string>,
  edges: 'dependency' | 'any'
): Set<string> {
  const found = new Set<string>()
  const queue = [...roots]
  while (queue.length > 0) {
    const current = queue.shift()
    for (const task of tasks) {
      const refs = edges === 'any' ? [...task.dependsOn, ...task.orderAfter] : task.dependsOn
      if (current !== undefined && refs.includes(current) && !found.has(task.id)) {
        found.add(task.id)
        queue.push(task.id)
      }
    }
  }
  return found
}

/** Length of the longest chain of tasks that wait on each task, over both edge kinds. */
export function downstreamLengths(tasks: readonly TaskSpec[]): Map<string, number> {
  const lengths = new Map<string, number>()
  const visiting = new Set<string>()
  const measure = (id: string): number => {
    const known = lengths.get(id)
    if (known !== undefined) {
      return known
    }
    if (visiting.has(id)) {
      return 0
    }
    visiting.add(id)
    let longest = 0
    for (const task of tasks) {
      if (task.dependsOn.includes(id) || task.orderAfter.includes(id)) {
        longest = Math.max(longest, 1 + measure(task.id))
      }
    }
    visiting.delete(id)
    lengths.set(id, longest)
    return longest
  }
  for (const task of tasks) {
    measure(task.id)
  }
  return lengths
}

export type GraphShape = {
  taskCount: number
  dependencyEdges: number
  orderingEdges: number
  criticalPath: number
  checkpointSubjects: string[]
  peakWidth: number
  width: number
}

/** The projected shape the orchestrator and the stage sheet see once a graph is accepted. */
export function graphShape(tasks: readonly TaskSpec[], width: number): GraphShape {
  const lengths = downstreamLengths(tasks)
  const levels = new Map<string, number>()
  const levelOf = (task: TaskSpec, seen: Set<string>): number => {
    const known = levels.get(task.id)
    if (known !== undefined) {
      return known
    }
    if (seen.has(task.id)) {
      return 0
    }
    seen.add(task.id)
    let level = 0
    for (const ref of [...task.dependsOn, ...task.orderAfter]) {
      const upstream = tasks.find((candidate) => candidate.id === ref)
      level = Math.max(level, upstream ? 1 + levelOf(upstream, seen) : 0)
    }
    seen.delete(task.id)
    levels.set(task.id, level)
    return level
  }
  const perLevel = new Map<number, number>()
  for (const task of tasks) {
    const level = levelOf(task, new Set())
    perLevel.set(level, (perLevel.get(level) ?? 0) + 1)
  }
  const dependedOn = new Set(tasks.flatMap((task) => task.dependsOn))
  return {
    taskCount: tasks.length,
    dependencyEdges: tasks.reduce((sum, task) => sum + task.dependsOn.length, 0),
    orderingEdges: tasks.reduce((sum, task) => sum + task.orderAfter.length, 0),
    criticalPath: Math.max(0, ...[...lengths.values()].map((length) => length + 1)),
    checkpointSubjects: tasks.filter((task) => dependedOn.has(task.id)).map((task) => task.id),
    peakWidth: Math.max(0, ...perLevel.values()),
    width
  }
}

export function describeShape(shape: GraphShape): string {
  return (
    `${shape.taskCount} tasks, ${shape.dependencyEdges} dependency edges, ` +
    `${shape.orderingEdges} ordering edges, critical path ${shape.criticalPath}, ` +
    `checkpoint subjects [${shape.checkpointSubjects.join(', ')}], ` +
    `peak width ${shape.peakWidth} of ${shape.width}`
  )
}
