import type {
  GateCacheEntry,
  TaskGraphRunState,
  TaskGraphStageConfig,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { CastResolutionResult } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  PipelineActivityKind,
  PipelineRun,
  PipelineStage,
  StageRunState,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { isTerminalHandle } from '../../shared/terminal-handle-prefix'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import { runGateCommands } from './pipeline-gate-commands'
import { isLocalHostId } from './pipeline-stage-helpers'
import { changedBetween } from './scoped-worker-git'
import type { MemberKind, ScopedWorker } from './scoped-worker'
import {
  hostSupportsPeerTasks,
  peerGitMemberPath,
  routeTaskGraphEngine
} from './scoped-worker-peer-client'
import {
  findWorkItem,
  requireDraftGraph,
  taskGraphError,
  writeRecord,
  type WorkItem
} from './task-graph-model'

export type TaskGraphEngine = {
  runGate: typeof runGateCommands
  changedBetween: typeof changedBetween
  commitsBetween: (repoPath: string, from: string, to: string) => Promise<string[]>
  listTestFiles: (repoPath: string) => Promise<string[]>
  grepFiles: (repoPath: string, token: string) => Promise<string[]>
  /** Whether a remote host can fork, audit and merge tasks itself; a host not known to is treated as unable. */
  hostSupportsPeerTasks: (hostId: string) => Promise<boolean> | boolean
}

export type TaskGraphPassOptions = {
  engine?: Partial<TaskGraphEngine>
  /** Sessions the monitor saw go idle; a running record is also returned when its session is gone. */
  returnedSessionIds?: ReadonlySet<string>
}

export const NO_PASS_OPTIONS: TaskGraphPassOptions = {}

async function gitLines(repoPath: string, args: string[]): Promise<string[]> {
  try {
    const { stdout } = await gitExecFileAsync(args, { cwd: repoPath })
    return stdout.split('\0').filter((entry) => entry.length > 0)
  } catch {
    // git grep exits 1 when nothing matches
    return []
  }
}

const LOCAL_ENGINE: Omit<TaskGraphEngine, 'hostSupportsPeerTasks'> = {
  runGate: runGateCommands,
  changedBetween,
  commitsBetween: (repoPath, from, to) =>
    gitLines(repoPath, ['log', '-z', '--format=%H', `${from}..${to}`]),
  listTestFiles: (repoPath) => gitLines(repoPath, ['ls-files', '-z']),
  grepFiles: (repoPath, token) => gitLines(repoPath, ['grep', '-l', '-z', '-F', '-e', token])
}

const DEFAULT_ENGINE: TaskGraphEngine = {
  ...routeTaskGraphEngine(LOCAL_ENGINE),
  hostSupportsPeerTasks
}

export function resolveEngine(partial?: Partial<TaskGraphEngine>): TaskGraphEngine {
  return { ...DEFAULT_ENGINE, ...partial }
}

export type MemberTarget = {
  member: Member
  path: string
  kind: MemberKind
  branch: string | null
}

/** Everything one scheduling pass shares: who it runs for and the ports it acts through. */
export type PassEnv = {
  ctx: PipelineRuntimeContext
  wsId: string
  stageId: string
  runId: string
  worker: ScopedWorker
  engine: TaskGraphEngine
  targets: Map<string, MemberTarget>
  returnedSessionIds: ReadonlySet<string>
}

export type PassView = {
  workstream: Workstream
  run: PipelineRun
  stage: PipelineStage
  state: StageRunState
  graph: TaskGraphRunState
  config: TaskGraphStageConfig
}

/**
 * Local members, plus git members on a paired runtime whose host can run peer tasks. A peer
 * member's path is a token the routed git helpers send to its peer; other remote members have no
 * target and run serially under the orchestrator.
 */
export async function resolveMemberTargets(
  ctx: PipelineRuntimeContext,
  workstream: Workstream
): Promise<Map<string, MemberTarget>> {
  const targets = new Map<string, MemberTarget>()
  for (const member of workstream.members) {
    if (!isLocalHostId(member.hostId, workstream.ownerHostId)) {
      const peerPath = peerGitMemberPath(member)
      if (peerPath && (await DEFAULT_ENGINE.hostSupportsPeerTasks(member.hostId))) {
        targets.set(member.workspaceKey, {
          member,
          path: peerPath,
          kind: 'git',
          branch: member.branch
        })
      }
      continue
    }
    const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
    if (resolved) {
      targets.set(member.workspaceKey, {
        member,
        path: resolved.path,
        kind: resolved.kind,
        branch: resolved.kind === 'git' ? resolved.branch : null
      })
    }
  }
  return targets
}

/** The live stage view, or null when the pipeline moved on and the pass has nothing left to do. */
export function readPassView(env: PassEnv): PassView | null {
  const { workstream } = env.ctx.deps.workstreams.get(env.wsId)
  const run = workstream.pipelineRun
  const state = run?.stages[env.stageId]
  const stage = run?.definition.stages.find((candidate) => candidate.id === env.stageId)
  if (
    !run ||
    run.id !== env.runId ||
    run.status !== 'running' ||
    run.currentStageId !== env.stageId ||
    !state?.taskGraph ||
    !stage?.taskGraph
  ) {
    return null
  }
  return { workstream, run, stage, state, graph: state.taskGraph, config: stage.taskGraph }
}

export function pushActivity(
  draft: Workstream,
  kind: PipelineActivityKind,
  summary: string,
  subject: string,
  at: string
): void {
  draft.activity.push({ at, kind, summary, subject })
}

export function mergeGateCache(draft: Workstream, updates: Record<string, GateCacheEntry>): void {
  if (draft.pipelineRun && Object.keys(updates).length > 0) {
    draft.pipelineRun.gateCache = { ...draft.pipelineRun.gateCache, ...updates }
  }
}

export function nowIso(ctx: PipelineRuntimeContext): string {
  return new Date(ctx.now()).toISOString()
}

export function workerBinding(args: {
  sessionId: string
  role: 'work' | 'fix'
  member: Member
  cast: Extract<CastResolutionResult, { ok: true }>
  at: string
}): StageSessionBinding {
  const { sessionId, role, member, cast, at } = args
  return {
    sessionId,
    role,
    memberKey: member.workspaceKey,
    hostId: member.hostId,
    // a scoped worker launched in its task worktree is a terminal session, not a chat
    surface: isTerminalHandle(sessionId) ? 'terminal' : 'chat',
    agent: cast.agent,
    model: cast.model,
    family: cast.family,
    castReason: cast.reason,
    round: null,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: at,
    endedAt: null
  }
}

/** Rewrites one work item's record inside a mutate that re-validates the run, then runs `after`. */
export async function commitRecord(
  env: PassEnv,
  key: string,
  change: (record: TaskRunRecord, draft: Workstream) => TaskRunRecord,
  after?: (draft: Workstream, graph: TaskGraphRunState, at: string) => void
): Promise<void> {
  const at = nowIso(env.ctx)
  await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
    const graph = requireDraftGraph(draft, env.runId, env.stageId)
    const item = findWorkItem(graph, key)
    if (!item) {
      throw taskGraphError('task_not_found', `Work item "${key}" is gone.`, 'not_found')
    }
    writeRecord(graph, item, change(item.record, draft))
    after?.(draft, graph, at)
    if (draft.pipelineRun) {
      draft.pipelineRun.updatedAt = at
    }
  })
}

/** Stops a record, keeping its worktree, and wakes the orchestrator with a per-attempt subject. */
export async function stopItem(env: PassEnv, item: WorkItem, reason: string): Promise<void> {
  const summary = `${item.key} stopped: ${reason}`
  await commitRecord(
    env,
    item.key,
    (record) => ({ ...record, status: 'stopped', stopReason: reason, waitingForSlotSince: null }),
    (draft, _graph, at) => pushActivity(draft, 'stage-task-stopped', summary, item.key, at)
  )
  emitSignal(
    env.ctx,
    env.wsId,
    'stage-task-stopped',
    `${env.stageId}:${item.key}:a${item.record.attempt}:${env.ctx.now()}`,
    summary,
    false
  )
}
