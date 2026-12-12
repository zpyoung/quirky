import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import type {
  TaskGraphRunState,
  TaskRunRecord,
  TaskSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import { buildStageDecisionQuestion, type PipelineCaller } from './pipeline-stage-helpers'
import {
  nowIso,
  pushActivity,
  resolveEngine,
  resolveMemberTargets,
  type TaskGraphEngine
} from './task-graph-engine'
import {
  describeShape,
  graphShape,
  lockedPaths,
  newTaskGraphState,
  newTaskRecord,
  requireDraftGraph,
  requireDraftStageState,
  taskGraphError,
  touchRun
} from './task-graph-model'
import { assertValid, openOp, readGitHeads, requireSubmitted } from './task-graph-op-guards'
import { dropWithDependents, stopSessions } from './task-graph-rework'

export type TaskActionParams = {
  stageId?: string
  taskId: string
  action: 'widen' | 'redispatch' | 'drop' | 'stop' | 'complete'
  addScope?: string[]
  contract?: string
  head?: string
  reason: string
}

export type AmendTaskGraphParams = {
  stageId?: string
  add?: TaskSpec[]
  revise?: (Partial<TaskSpec> & { id: string })[]
  reclassify?: { from: string; to: string; as: 'dependency' | 'ordering' }[]
}

const REVISABLE_FIELDS = [
  'title',
  'contract',
  'acceptance',
  'scopeFiles',
  'memberKey',
  'dependsOn',
  'orderAfter'
] as const

/**
 * Validates and stores the orchestrator's task graph: every task starts pending, each git member's
 * green commit is its current HEAD, and with `requireGraphApproval` nothing dispatches until the
 * graph-approval decision is approved.
 */
export async function submitTaskGraph(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: { stageId?: string; tasks: TaskSpec[] },
  caller: PipelineCaller
): Promise<Workstream> {
  const { wsId, workstream, run, stage, state, config } = await openOp(
    ctx,
    id,
    params.stageId,
    caller
  )
  if (state.taskGraph && state.taskGraph.tasks.length > 0) {
    throw taskGraphError('graph_already_submitted', 'A task graph is already submitted; amend it.')
  }
  assertValid(params.tasks, workstream)

  const targets = await resolveMemberTargets(ctx, workstream)
  const memberKeys = [...new Set(params.tasks.map((task) => task.memberKey))]
  const dirty: string[] = []
  for (const key of memberKeys) {
    const target = targets.get(key)
    if (target?.kind === 'git' && (await ctx.readGitDirty(target.path)) === true) {
      dirty.push(key)
    }
  }
  if (dirty.length > 0) {
    throw taskGraphError(
      'member_dirty_at_open',
      `Commit or stash changes in ${dirty.join(', ')} before submitting the graph.`,
      'conflict',
      { memberKeys: dirty }
    )
  }
  const gitHeads = await readGitHeads(
    ctx,
    workstream,
    targets,
    state.startingCommitByMember,
    memberKeys
  )

  const approval = config.requireGraphApproval ? 'pending' : 'not-required'
  const shape = graphShape(params.tasks, config.width)
  const at = nowIso(ctx)
  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftState = requireDraftStageState(draft, run.id, stage.id)
    if (draftState.taskGraph && draftState.taskGraph.tasks.length > 0) {
      throw taskGraphError('graph_already_submitted', 'A task graph is already submitted.')
    }
    draftState.taskGraph = {
      ...newTaskGraphState(),
      tasks: structuredClone(params.tasks),
      revision: 1,
      records: Object.fromEntries(params.tasks.map((task) => [task.id, newTaskRecord()])),
      greenByMember: { ...gitHeads },
      integrationHeadByMember: { ...gitHeads },
      approval
    }
    touchRun(draft, at)
  })

  if (approval === 'pending') {
    try {
      await ctx.deps.decisions.fileForPipeline(wsId, {
        question: buildStageDecisionQuestion({
          kind: 'graph-approval',
          stage,
          state,
          reason: describeShape(shape)
        }),
        options: optionsForStageDecision('graph-approval'),
        stage: {
          kind: 'graph-approval',
          pipelineRunId: run.id,
          stageId: stage.id,
          round: null,
          sessionId: null,
          skill: null,
          degradedFrom: [],
          memberKeys
        }
      })
    } catch (error) {
      await ctx.deps.workstreams.mutate(wsId, (draft) => {
        requireDraftStageState(draft, run.id, stage.id).taskGraph = null
      })
      throw error
    }
  }
  emitSignal(
    ctx,
    wsId,
    'stage-graph-accepted',
    `${stage.id}:r1`,
    `Task graph accepted: ${describeShape(shape)}`,
    false
  )
  return ctx.deps.workstreams.get(wsId).workstream
}

function reclassifyEdge(
  tasks: TaskSpec[],
  edge: { from: string; to: string; as: 'dependency' | 'ordering' }
): void {
  const successor = tasks.find((task) => task.id === edge.to)
  if (!successor || ![...successor.dependsOn, ...successor.orderAfter].includes(edge.from)) {
    throw taskGraphError(
      'edge_not_found',
      `Task "${edge.to}" has no edge from "${edge.from}".`,
      'not_found'
    )
  }
  successor.dependsOn = successor.dependsOn.filter((dep) => dep !== edge.from)
  successor.orderAfter = successor.orderAfter.filter((dep) => dep !== edge.from)
  if (edge.as === 'dependency') {
    successor.dependsOn.push(edge.from)
  } else {
    successor.orderAfter.push(edge.from)
  }
}

/** Adds tasks and revises or reclassifies pending ones; each change appends an amendment. */
export async function amendTaskGraph(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: AmendTaskGraphParams,
  caller: PipelineCaller,
  engine?: Partial<TaskGraphEngine>
): Promise<Workstream> {
  const { wsId, workstream, run, stage, state } = await openOp(ctx, id, params.stageId, caller)
  const graph = requireSubmitted(state)
  const next = structuredClone(graph.tasks)
  const summaries: string[] = []
  const touched = new Set<string>()
  const addedIds = new Set((params.add ?? []).map((task) => task.id))
  const widened: { spec: TaskSpec; paths: string[] }[] = []
  const requirePending = (taskId: string): void => {
    if (addedIds.has(taskId)) {
      return
    }
    if (!next.some((task) => task.id === taskId)) {
      throw taskGraphError('task_not_found', `No task "${taskId}".`, 'not_found')
    }
    const status = graph.records[taskId]?.status
    if (status !== 'pending') {
      throw taskGraphError(
        'task_not_pending',
        `Task "${taskId}" is ${status}; only pending tasks can be amended.`
      )
    }
    touched.add(taskId)
  }
  for (const task of params.add ?? []) {
    next.push(structuredClone(task))
    summaries.push(`added ${task.id}`)
  }
  for (const change of params.revise ?? []) {
    requirePending(change.id)
    const target = next.find((task) => task.id === change.id)
    const fields = REVISABLE_FIELDS.filter((field) => change[field] !== undefined)
    if (target) {
      const before = target.scopeFiles
      Object.assign(target, structuredClone(Object.fromEntries(fields.map((f) => [f, change[f]]))))
      const original = graph.tasks.find((task) => task.id === change.id)
      const paths = target.scopeFiles.filter((path) => !before.includes(path))
      if (original && paths.length > 0) {
        widened.push({ spec: original, paths: [...new Set(paths)] })
      }
    }
    summaries.push(`revised ${change.id} (${fields.join(', ')})`)
  }
  for (const edge of params.reclassify ?? []) {
    requirePending(edge.to)
    reclassifyEdge(next, edge)
    summaries.push(`reclassified ${edge.from} -> ${edge.to} as ${edge.as}`)
  }
  assertValid(next, workstream)
  for (const { spec, paths } of widened) {
    await checkWiden(ctx, resolveEngine(engine), workstream, graph, spec, paths)
  }
  const unseeded = [...new Set(next.map((task) => task.memberKey))].filter(
    (key) => graph.greenByMember[key] === undefined
  )
  const seeds =
    unseeded.length > 0
      ? await readGitHeads(
          ctx,
          workstream,
          await resolveMemberTargets(ctx, workstream),
          state.startingCommitByMember,
          unseeded
        )
      : {}

  const at = nowIso(ctx)
  const by = caller.agentSessionId ?? 'orchestrator'
  return ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftGraph = requireDraftGraph(draft, run.id, stage.id)
    const unchanged =
      draftGraph.revision === graph.revision &&
      [...touched].every((taskId) => draftGraph.records[taskId]?.status === 'pending')
    if (!unchanged) {
      throw taskGraphError('task_graph_changed', 'The task graph changed during this operation.')
    }
    for (const { spec, paths } of widened) {
      if (paths.some((path) => lockedPaths(draftGraph, (item) => item.key === spec.id).has(path))) {
        throw taskGraphError('widen_locked', 'A file was locked during this operation.')
      }
    }
    draftGraph.tasks = next
    for (const [key, head] of Object.entries(seeds)) {
      if (draftGraph.greenByMember[key] === undefined) {
        draftGraph.greenByMember[key] = head
        draftGraph.integrationHeadByMember[key] = head
      }
    }
    for (const task of params.add ?? []) {
      draftGraph.records[task.id] = newTaskRecord()
    }
    for (const summary of summaries) {
      draftGraph.amendments.push({ at, by, summary })
    }
    draftGraph.revision += 1
    touchRun(draft, at)
  })
}

async function checkWiden(
  ctx: PipelineRuntimeContext,
  engine: TaskGraphEngine,
  workstream: Workstream,
  graph: TaskGraphRunState,
  spec: TaskSpec,
  addScope: string[]
): Promise<void> {
  const locked = lockedPaths(graph, (item) => item.key === spec.id)
  const clashes = addScope.filter((path) => locked.has(path))
  if (clashes.length > 0) {
    throw taskGraphError(
      'widen_locked',
      `${clashes.join(', ')} is in the scope of running or accepted work.`,
      'conflict',
      { paths: clashes }
    )
  }
  const base = graph.records[spec.id]?.base
  const green = graph.greenByMember[spec.memberKey]
  const target = (await resolveMemberTargets(ctx, workstream)).get(spec.memberKey)
  if (base && green && target?.kind === 'git') {
    const changed = await engine.changedBetween(target.path, base, green, addScope)
    if (changed.length > 0) {
      throw taskGraphError(
        'widen_changed_on_green',
        `${changed.join(', ')} changed on the green commit since ${spec.id} forked; redispatch it instead.`,
        'conflict',
        { paths: changed }
      )
    }
  }
}

function requireRemoteSerialRunning(
  record: TaskRunRecord | undefined,
  taskId: string
): TaskRunRecord {
  if (record?.degraded !== 'remote-serial' || record.status !== 'running') {
    throw taskGraphError(
      'task_not_remote_serial',
      `Task "${taskId}" is not a running remote-serial task.`
    )
  }
  return record
}

/** Marks a remote-serial task merged on the orchestrator's word; nothing is audited, merged or gated. */
async function completeRemoteTask(
  ctx: PipelineRuntimeContext,
  wsId: string,
  target: { runId: string; stageId: string; taskId: string },
  params: TaskActionParams,
  caller: PipelineCaller
): Promise<Workstream> {
  const at = nowIso(ctx)
  const by = caller.agentSessionId ?? 'orchestrator'
  return ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftGraph = requireDraftGraph(draft, target.runId, target.stageId)
    const current = requireRemoteSerialRunning(draftGraph.records[target.taskId], target.taskId)
    draftGraph.records[target.taskId] = {
      ...current,
      status: 'merged',
      mergeCommit: params.head ?? null,
      waitingForSlotSince: null
    }
    const summary = `completed ${target.taskId} serially on its remote member: ${params.reason}`
    draftGraph.amendments.push({ at, by, summary })
    pushActivity(draft, 'stage-task-merged', summary, target.taskId, at)
    touchRun(draft, at)
  })
}

/** Widens, redispatches, drops, stops or completes one task. The floor rules apply to widening, whoever asks. */
export async function taskAction(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: TaskActionParams,
  caller: PipelineCaller,
  engine?: Partial<TaskGraphEngine>
): Promise<Workstream> {
  const { wsId, workstream, run, stage, state } = await openOp(ctx, id, params.stageId, caller)
  const graph = requireSubmitted(state)
  const spec = graph.tasks.find((task) => task.id === params.taskId)
  const record = graph.records[params.taskId]
  if (!spec || !record) {
    throw taskGraphError('task_not_found', `No task "${params.taskId}".`, 'not_found')
  }
  if (params.action === 'complete') {
    requireRemoteSerialRunning(record, spec.id)
    return completeRemoteTask(
      ctx,
      wsId,
      { runId: run.id, stageId: stage.id, taskId: spec.id },
      params,
      caller
    )
  }
  const { action, reason } = params
  const addScope = [...new Set(params.addScope ?? [])]
  const allowed =
    action === 'drop'
      ? ['pending', 'running', 'accepted', 'stopped', 'superseded']
      : action === 'stop'
        ? ['pending', 'running', 'accepted']
        : ['pending', 'stopped']
  if (!allowed.includes(record.status)) {
    throw taskGraphError(
      'task_not_pending',
      `Task "${spec.id}" is ${record.status}; cannot ${action} it.`
    )
  }
  if (action === 'widen') {
    if (addScope.length === 0) {
      throw taskGraphError(
        'widen_scope_required',
        'Widening needs at least one path in addScope.',
        'invalid_argument'
      )
    }
    await checkWiden(ctx, resolveEngine(engine), workstream, graph, spec, addScope)
  }

  const at = nowIso(ctx)
  const by = caller.agentSessionId ?? 'orchestrator'
  let sessions: string[] = []
  const updated = await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftGraph = requireDraftGraph(draft, run.id, stage.id)
    const draftSpec = draftGraph.tasks.find((task) => task.id === spec.id)
    const current = draftGraph.records[spec.id]
    if (!draftSpec || !current || !allowed.includes(current.status)) {
      throw taskGraphError('task_graph_changed', 'The task changed during this operation.')
    }
    let summary = `${action} ${spec.id}: ${reason}`
    if (action === 'drop') {
      sessions = dropWithDependents(draft, draftGraph, [spec.id], reason, at)
    } else if (action === 'stop') {
      sessions = current.status === 'running' && current.sessionId ? [current.sessionId] : []
      draftGraph.records[spec.id] = {
        ...current,
        status: 'stopped',
        stopReason: reason,
        waitingForSlotSince: null
      }
    } else {
      if (action === 'widen') {
        if (
          addScope.some((path) => lockedPaths(draftGraph, (item) => item.key === spec.id).has(path))
        ) {
          throw taskGraphError('widen_locked', 'A file was locked during this operation.')
        }
        draftSpec.scopeFiles = [...new Set([...draftSpec.scopeFiles, ...addScope])]
        summary = `widened ${spec.id} by ${addScope.join(', ')}: ${reason}`
      }
      if (params.contract !== undefined) {
        draftSpec.contract = params.contract
      }
      const reset: TaskRunRecord = {
        ...current,
        status: 'pending',
        stopReason: null,
        attempt: 0,
        waitingForSlotSince: null
      }
      draftGraph.records[spec.id] = reset
    }
    if (action === 'widen' || action === 'redispatch') {
      draftGraph.revision += 1
    }
    draftGraph.amendments.push({ at, by, summary })
    touchRun(draft, at)
  })
  await stopSessions(ctx, sessions)
  return updated
}

export { applyStalledSettlement, recordRework } from './task-graph-rework'
