import type {
  TaskRunRecord,
  TaskSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { fileCastOrSkillFailureDecision, resolveStageCast } from './pipeline-member-selection'
import { emitSignal } from './pipeline-context'
import { findUnsettledStageDecision, isLocalHostId } from './pipeline-stage-helpers'
import { ScopeLockedError } from './scoped-worker'
import { parsePeerPath } from './scoped-worker-peer-client'
import {
  commitRecord,
  nowIso,
  readPassView,
  stopItem,
  workerBinding,
  type MemberTarget,
  type PassEnv,
  type PassView
} from './task-graph-engine'
import {
  findWorkItem,
  listWorkItems,
  lockedPaths,
  newTaskRecord,
  requireDraftGraph,
  type WorkItem
} from './task-graph-model'
import { readyTasks } from './task-graph-readiness'

type DispatchPlan = {
  base: string
  attempt: number
  prior: TaskRunRecord | null
  contract: string
  locks: ReadonlySet<string>
}

export type DispatchOutcome = 'dispatched' | 'locked' | 'stopped' | 'blocked'

const STALE_STATUSES: ReadonlySet<string> = new Set(['pending', 'dropped'])

/** Discards worktrees of dropped, superseded and redispatched records, then clears their paths. */
export async function cleanupStaleRecords(env: PassEnv): Promise<void> {
  const view = readPassView(env)
  if (!view) {
    return
  }
  for (const item of listWorkItems(view.graph)) {
    const { record } = item
    const holdsWork =
      record.worktreePath !== null || record.branch !== null || record.sessionId !== null
    if (record.status !== 'superseded' && !(STALE_STATUSES.has(record.status) && holdsWork)) {
      continue
    }
    const target = env.targets.get(item.memberKey)
    if (target) {
      try {
        await env.worker.discard(record, target.path)
      } catch {
        // left in place; the next pass retries the removal
        continue
      }
    }
    await commitRecord(env, item.key, (current) =>
      current.status === 'dropped'
        ? { ...current, worktreePath: null, branch: null, sessionId: null }
        : { ...newTaskRecord(), heldBy: current.heldBy }
    )
  }
}

async function resolveWorkerCast(env: PassEnv, item: WorkItem, target: MemberTarget) {
  const view = readPassView(env)
  if (!view) {
    return null
  }
  const role = item.kind === 'fix' ? 'fix' : 'work'
  const onPeer = parsePeerPath(target.path) !== null
  const cast = await resolveStageCast(env.ctx, {
    workstream: view.workstream,
    cast: view.config.implementerCast ?? view.stage.cast,
    override: view.state.castOverrides[role] ?? null,
    role,
    stageSkill: null,
    allowPromptOnly: true,
    isRemoteMember: onPeer,
    memberPath: onPeer ? null : target.path,
    authorFamilies: []
  })
  if (cast.ok) {
    return cast
  }
  const kind = cast.kind === 'missing-skill' ? 'missing-skill' : 'cast-fallback'
  if (!findUnsettledStageDecision(view.workstream, view.run.id, view.stage.id, kind)) {
    await fileCastOrSkillFailureDecision(env.ctx, {
      workstreamId: env.wsId,
      runId: view.run.id,
      stage: view.stage,
      state: view.state,
      role,
      round: null,
      stageSkill: null,
      memberKeys: [item.memberKey],
      castFailure: cast,
      signalSummary: `Could not launch ${item.key} for ${view.stage.name}`
    })
  }
  return null
}

/**
 * Launches one scoped worker and stores its record and session binding. A launch error stops the
 * record instead of aborting the pass; a failed store stops the session and rethrows.
 */
export async function dispatchWork(
  env: PassEnv,
  item: WorkItem,
  plan: DispatchPlan
): Promise<DispatchOutcome> {
  const view = readPassView(env)
  const target = env.targets.get(item.memberKey)
  if (!view || !target) {
    return 'blocked'
  }
  const cast = await resolveWorkerCast(env, item, target)
  if (!cast) {
    return 'blocked'
  }
  let record: TaskRunRecord
  try {
    record = await env.worker.dispatch({
      workstream: view.workstream,
      stage: view.stage,
      member: target.member,
      memberPath: target.path,
      memberKind: target.kind,
      taskId: item.key,
      kind: item.kind,
      base: plan.base,
      scopeFiles: item.scopeFiles,
      contract: plan.contract,
      acceptance: item.acceptance,
      cast: { agent: cast.agent, model: cast.model, effort: cast.effort },
      attempt: plan.attempt,
      heldLockPaths: plan.locks,
      ...(plan.prior ? { record: plan.prior } : {})
    })
  } catch (error) {
    if (error instanceof ScopeLockedError) {
      return 'locked'
    }
    await stopItem(
      env,
      item,
      `dispatch failed: ${error instanceof Error ? error.message : String(error)}`
    )
    return 'stopped'
  }
  const sessionId = record.sessionId
  if (sessionId === null) {
    await stopItem(env, item, 'dispatch returned no session')
    return 'stopped'
  }
  const at = nowIso(env.ctx)
  try {
    await commitRecord(
      env,
      item.key,
      (current) => ({
        ...record,
        heldBy: current.heldBy,
        reworkRulings: current.reworkRulings
      }),
      (draft) => {
        draft.pipelineRun?.stages[env.stageId]?.sessions.push(
          workerBinding({
            sessionId,
            role: item.kind === 'fix' ? 'fix' : 'work',
            member: target.member,
            cast,
            at
          })
        )
      }
    )
  } catch (error) {
    await env.ctx.deps.stopSession(sessionId).catch(() => undefined)
    if (plan.prior === null) {
      await env.worker.discard(record, target.path).catch(() => undefined)
    }
    throw error
  }
  return 'dispatched'
}

/** The one automatic retry: a fresh session in the same worktree with the failure in its brief. */
export async function retryItem(
  env: PassEnv,
  item: WorkItem,
  failure: { command: string; outputTail: string }
): Promise<DispatchOutcome> {
  const view = readPassView(env)
  if (!view) {
    return 'blocked'
  }
  const contract = [
    item.contract,
    '',
    'Your previous attempt failed acceptance when Quirky ran it. Fix it in this worktree.',
    `Failed command: ${failure.command}`,
    failure.outputTail
  ].join('\n')
  return dispatchWork(env, item, {
    base: item.record.base ?? '',
    attempt: item.record.attempt + 1,
    prior: item.record,
    contract,
    locks: lockedPaths(view.graph, (other) => other.key === item.key)
  })
}

function remoteMemberHost(view: PassView, memberKey: string): string | null {
  const member = view.workstream.members.find((entry) => entry.workspaceKey === memberKey)
  return member && !isLocalHostId(member.hostId, view.workstream.ownerHostId) ? member.hostId : null
}

/**
 * Starts a task on a remote host that cannot run peer tasks: it runs with no worker, labelled
 * remote-serial, and the orchestrator is woken to do the work itself and then call `complete`.
 */
async function startRemoteSerial(env: PassEnv, task: TaskSpec): Promise<boolean> {
  let started = false
  await commitRecord(env, task.id, (current) => {
    if (current.status !== 'pending') {
      return current
    }
    started = true
    return {
      ...current,
      status: 'running',
      attempt: 1,
      degraded: 'remote-serial',
      waitingForSlotSince: null
    }
  })
  if (started) {
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-task-returned',
      `${env.stageId}:${task.id}:remote-serial`,
      `${task.id} runs serially under you on ${task.memberKey}: do it there, then complete it`,
      false
    )
  }
  return started
}

/** Dispatches pending fix packets, then ready tasks, up to the stage width. */
export async function dispatchStep(env: PassEnv): Promise<void> {
  const view = readPassView(env)
  if (!view || view.graph.mainTreePaused || view.graph.approval === 'pending') {
    return
  }
  const { graph, config } = view
  const items = listWorkItems(graph)
  const busyMembers = new Set(
    items.filter((item) => item.record.status === 'running').map((item) => item.memberKey)
  )
  let free =
    config.width -
    items.filter(
      (item) => item.record.status === 'running' && item.record.degraded !== 'remote-serial'
    ).length
  const locks = lockedPaths(graph)

  for (const item of items) {
    const target = env.targets.get(item.memberKey)
    const base = graph.greenByMember[item.memberKey]
    if (item.kind !== 'fix' || item.record.status !== 'pending' || free <= 0 || !target || !base) {
      continue
    }
    const fixLocks = lockedPaths(
      graph,
      (other) =>
        other.record.status === 'accepted' && other.record.heldBy.includes(item.checkpointId ?? '')
    )
    const outcome = await dispatchWork(env, item, {
      base,
      attempt: 1,
      prior: null,
      contract: item.contract,
      locks: fixLocks
    })
    if (outcome === 'dispatched') {
      free -= 1
      for (const path of item.scopeFiles) {
        locks.add(path)
      }
    }
  }

  const remoteBusy = new Set(
    items
      .filter(
        (item) => item.record.status === 'running' && item.record.degraded === 'remote-serial'
      )
      .map((item) => item.memberKey)
  )
  const waiting: string[] = []
  for (const task of readyTasks(graph)) {
    const target = env.targets.get(task.memberKey)
    const item = findWorkItem(graph, task.id)
    const remoteHost = remoteMemberHost(view, task.memberKey)
    // a remote member with no peer target, or no green commit to fork from, runs serially
    if (remoteHost !== null && (!target || graph.greenByMember[task.memberKey] === undefined)) {
      const blocked = remoteBusy.has(task.memberKey) || task.scopeFiles.some((p) => locks.has(p))
      if (!blocked && (await startRemoteSerial(env, task))) {
        remoteBusy.add(task.memberKey)
        for (const path of task.scopeFiles) {
          locks.add(path)
        }
      }
      continue
    }
    const base = target?.kind === 'git' ? graph.greenByMember[task.memberKey] : ''
    if (!target || !item || base === undefined) {
      continue
    }
    if (task.scopeFiles.some((path) => locks.has(path))) {
      continue
    }
    if (target.kind === 'folder' && busyMembers.has(task.memberKey)) {
      continue
    }
    if (free <= 0) {
      waiting.push(task.id)
      continue
    }
    const outcome = await dispatchWork(env, item, {
      base,
      attempt: 1,
      prior: null,
      contract: task.contract,
      locks
    })
    if (outcome === 'dispatched') {
      free -= 1
      for (const path of task.scopeFiles) {
        locks.add(path)
      }
      busyMembers.add(task.memberKey)
    }
  }
  await markWaiting(env, waiting)
}

async function markWaiting(env: PassEnv, taskIds: string[]): Promise<void> {
  if (taskIds.length === 0) {
    return
  }
  const at = nowIso(env.ctx)
  const marked: string[] = []
  await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
    const graph = requireDraftGraph(draft, env.runId, env.stageId)
    for (const id of taskIds) {
      const record = graph.records[id]
      if (record?.status === 'pending' && record.waitingForSlotSince === null) {
        record.waitingForSlotSince = at
        marked.push(id)
      }
    }
  })
  for (const id of marked) {
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-slot-wait',
      `${env.stageId}:${id}`,
      `${id} is ready and waiting for a slot`,
      false
    )
  }
}
