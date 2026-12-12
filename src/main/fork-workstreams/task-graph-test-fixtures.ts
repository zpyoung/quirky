import type {
  Finding,
  GateRecord,
  LensSpec,
  TaskGraphRunState,
  TaskGraphStageConfig,
  TaskRunRecord,
  TaskSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { recordLensReport } from './lens-round'
import { makeReport } from './lens-round-test-fixtures'
import type { PipelineRuntimeContext } from './pipeline-context'
import type { RunGateCommandsInput } from './pipeline-gate-commands'
import { createEmptyStageState } from './pipeline-stage-helpers'
import {
  makeStage,
  MEMBER_API,
  MEMBER_FOLDER,
  ORCH_CALLER,
  type createHarness
} from './pipeline-test-harness'
import {
  ScopeLockedError,
  type DispatchInput,
  type EvaluateResult,
  type MergeResult,
  type ScopedWorker
} from './scoped-worker'
import type { TaskGraphEngine, TaskGraphPassOptions } from './task-graph-engine'
import { newTaskRecord } from './task-graph-model'
import { submitTaskGraph } from './task-graph-ops'
import { runPass } from './task-graph-scheduler'

export type Harness = ReturnType<typeof createHarness>

export const WS_ID = 'ws_1'
export const GRAPH_STAGE = 'graph'
export const GRAPH_RUN = 'run_tg'
const NOW = '2026-12-11T00:00:00.000Z'

export const CHECKPOINT_LENSES: LensSpec[] = [
  {
    id: 'correctness',
    name: 'Correctness',
    skill: null,
    prompt: 'Hunt bugs.',
    cast: null,
    idPrefix: 'C'
  },
  {
    id: 'safety',
    name: 'Safety',
    skill: null,
    prompt: 'Hunt unsafe code.',
    cast: null,
    idPrefix: 'S'
  }
]

export function graphConfig(overrides: Partial<TaskGraphStageConfig> = {}): TaskGraphStageConfig {
  return {
    width: 4,
    requireGraphApproval: false,
    implementerCast: null,
    gate: {
      build: null,
      targetedTest: null,
      testGlob: null,
      fullSuite: { command: 'pnpm test', ci: null, timeoutSeconds: 600 },
      mergeGateCi: null,
      timeoutSeconds: 600
    },
    checkpoints: { enabled: true, maxOpen: 2, lenses: CHECKPOINT_LENSES },
    ...overrides
  }
}

export function memberOf(workspaceKey: WorkspaceKey, hostId = 'local'): Member {
  return {
    hostId,
    workspaceKey,
    ownership: 'owned',
    repoIdentity: null,
    branch: null,
    addedAt: NOW,
    addedBy: 'orchestrator'
  }
}

/** Seeds a running pipeline whose only stage is the task-graph stage (or a standard stage). */
export async function seedGraphRun(
  h: Harness,
  options: { config?: Partial<TaskGraphStageConfig>; kind?: 'task-graph' | 'standard' } = {}
): Promise<void> {
  const stage =
    options.kind === 'standard'
      ? makeStage({ id: GRAPH_STAGE, name: 'Graph' })
      : makeStage({
          id: GRAPH_STAGE,
          name: 'Graph',
          kind: 'task-graph',
          taskGraph: graphConfig(options.config)
        })
  await h.mutateWorkstream((draft) => {
    const state = createEmptyStageState(stage.id)
    state.status = 'open'
    state.openedAt = NOW
    state.startingCommitByMember = { [MEMBER_API]: 'head_api_1' }
    draft.pipelineRun = {
      id: GRAPH_RUN,
      pipelineId: 'p',
      definition: { id: 'p', name: 'P', description: '', defaultFor: [], stages: [stage] },
      status: 'running',
      currentStageId: stage.id,
      stages: { [stage.id]: state },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: NOW,
      updatedAt: NOW
    }
    draft.authorship = {
      [MEMBER_API]: [
        {
          sessionId: 'claude_work_0',
          agent: 'claude',
          model: 'claude-sonnet-4-5',
          family: 'claude',
          attributed: true,
          recordedAt: NOW
        }
      ]
    }
  })
}

export function task(id: string, overrides: Partial<TaskSpec> = {}): TaskSpec {
  return {
    id,
    title: `Task ${id}`,
    contract: `Build ${id}`,
    acceptance: [`test-${id}`],
    scopeFiles: [`src/${id}.ts`],
    memberKey: MEMBER_API,
    dependsOn: [],
    orderAfter: [],
    ...overrides
  }
}

export function runtimeCtx(h: Harness): PipelineRuntimeContext {
  return h.pipelines['ctx']
}

export function graphOf(h: Harness): TaskGraphRunState {
  const graph = h.getWorkstream().pipelineRun?.stages[GRAPH_STAGE]?.taskGraph
  if (!graph) {
    throw new Error('the stage has no task graph')
  }
  return graph
}

export function recordOf(h: Harness, taskId: string): TaskRunRecord {
  const record = graphOf(h).records[taskId]
  if (!record) {
    throw new Error(`no record for ${taskId}`)
  }
  return record
}

export function statusOf(h: Harness, taskId: string): string {
  return recordOf(h, taskId).status
}

/** Edits the stored graph directly, to set up states the scheduler would otherwise take passes to reach. */
export async function patchGraph(
  h: Harness,
  change: (graph: TaskGraphRunState) => void
): Promise<void> {
  await h.mutateWorkstream((draft) => {
    const graph = draft.pipelineRun?.stages[GRAPH_STAGE]?.taskGraph
    if (graph) {
      change(graph)
    }
  })
}

export function checkpointLensSession(h: Harness, checkpointId: string, lensId: string): string {
  const checkpoint = graphOf(h).checkpoints.find((entry) => entry.id === checkpointId)
  const sessionId = checkpoint?.round?.lenses[lensId]?.sessionId
  if (!sessionId) {
    throw new Error(`no ${lensId} session for ${checkpointId}`)
  }
  return sessionId
}

/** Has a checkpoint lens report from its own bound session. */
export function reportCheckpointLens(
  h: Harness,
  checkpointId: string,
  lensId: string,
  findings: Finding[] = []
) {
  const sessionId = checkpointLensSession(h, checkpointId, lensId)
  return recordLensReport(
    runtimeCtx(h),
    undefined,
    { report: makeReport(lensId, sessionId, findings) },
    { agentSessionId: sessionId }
  )
}

export function signalKinds(h: Harness): string[] {
  return h.signals.filter((s) => s.target === 'orchestrator').map((s) => s.signal.kind)
}

export function runningRecord(taskId: string, base = 'head_api_1'): TaskRunRecord {
  return {
    ...newTaskRecord(),
    status: 'running',
    attempt: 1,
    base,
    headAtDispatch: base,
    worktreePath: `/wt/${taskId}-a1`,
    branch: `quirky/${taskId}-a1`,
    sessionId: `sess_${taskId}-a1`
  }
}

type EvaluationScript = EvaluateResult | 'accepted'

export function createFakeWorker(h: Harness) {
  const dispatched: DispatchInput[] = []
  const merged: { taskId: string; integrationHead: string }[] = []
  const discarded: TaskRunRecord[] = []
  const evaluations = new Map<string, EvaluationScript[]>()
  const mergeResults = new Map<string, MergeResult>()
  const ownerOfWorktree = new Map<string, string>()
  const failDispatch = new Set<string>()
  let mergeSeq = 0

  const taskIdOf = (record: TaskRunRecord): string =>
    ownerOfWorktree.get(record.worktreePath ?? '') ?? ''

  const worker: ScopedWorker = {
    dispatch: async (input) => {
      if (failDispatch.has(input.taskId)) {
        throw new Error('launcher down')
      }
      const locked = input.scopeFiles.filter((path) => input.heldLockPaths.has(path))
      if (locked.length > 0) {
        throw new ScopeLockedError(locked)
      }
      dispatched.push(input)
      const isFolder = input.memberKind === 'folder'
      const name = `${input.taskId}-a${input.attempt}`
      const reuse = input.attempt > 1 ? input.record?.worktreePath : null
      const worktreePath = isFolder ? input.memberPath : (reuse ?? `/wt/${name}`)
      const sessionId = `sess_${name}`
      ownerOfWorktree.set(worktreePath, input.taskId)
      h.aliveSessions.add(sessionId)
      return {
        ...(input.record ?? newTaskRecord()),
        status: 'running',
        attempt: input.attempt,
        base: input.base,
        headAtDispatch: isFolder ? null : input.base,
        worktreePath,
        branch: isFolder ? null : `quirky/${name}`,
        sessionId,
        treeHash: null,
        commit: null,
        mergeCommit: null,
        stopReason: null,
        waitingForSlotSince: null,
        degraded: isFolder ? 'folder' : null
      }
    },
    evaluateReturn: async (record) => {
      const taskId = taskIdOf(record)
      const scripted = evaluations.get(taskId)?.shift() ?? 'accepted'
      if (scripted !== 'accepted') {
        return scripted
      }
      return {
        outcome: 'accepted',
        treeHash: `tree_${taskId}`,
        commit: `commit_${taskId}`,
        record: {
          ...record,
          status: 'accepted',
          treeHash: `tree_${taskId}`,
          commit: `commit_${taskId}`
        },
        cacheUpdates: {}
      }
    },
    merge: async (record, target) => {
      const taskId = taskIdOf(record)
      merged.push({ taskId, integrationHead: target.integrationHead })
      const scripted = mergeResults.get(taskId)
      if (scripted) {
        return scripted
      }
      mergeSeq += 1
      const mergeCommit = `merge_${mergeSeq}`
      return { mergeCommit, record: { ...record, status: 'merged', mergeCommit } }
    },
    discard: async (record) => {
      discarded.push(record)
    }
  }

  return {
    worker,
    dispatched,
    merged,
    discarded,
    dispatchedIds: () => dispatched.map((input) => `${input.taskId}#${input.attempt}`),
    /** Ends the task's session so the next pass treats it as returned. */
    finish: (taskId: string, attempt = 1) => {
      h.aliveSessions.delete(`sess_${taskId}-a${attempt}`)
    },
    script: (taskId: string, ...results: EvaluationScript[]) => {
      evaluations.set(taskId, results)
    },
    scriptMerge: (taskId: string, result: MergeResult | null) => {
      if (result) {
        mergeResults.set(taskId, result)
      } else {
        mergeResults.delete(taskId)
      }
    },
    failDispatchFor: (taskId: string) => {
      failDispatch.add(taskId)
    }
  }
}

export function acceptanceFailure(command = 'test-x'): EvaluateResult {
  return { outcome: 'acceptance-failed', command, outputTail: 'boom', cacheUpdates: {} }
}

export function createFakeEngine() {
  const gates: RunGateCommandsInput[] = []
  const results: GateRecord['result'][] = []
  let changedFor: (from: string, to: string, paths: string[]) => string[] = (_f, _t, paths) => paths
  let commitsFor: (from: string, to: string) => string[] = () => []
  const engine: Partial<TaskGraphEngine> = {
    runGate: async (input) => {
      gates.push(input)
      const result = results.shift() ?? 'passed'
      return {
        record: {
          id: 'fake',
          kind: input.kind,
          memberKey: input.memberKey,
          base: input.base,
          head: input.head,
          commands: input.commands,
          result,
          via: input.ci ? 'ci' : 'local',
          ciRunUrl: null,
          failedCommand: result === 'failed' ? (input.commands.at(0) ?? null) : null,
          outputTail: null,
          at: NOW
        },
        cacheUpdates: {}
      }
    },
    changedBetween: async (_repo, from, to, paths) => changedFor(from, to, paths),
    commitsBetween: async (_repo, from, to) => commitsFor(from, to),
    listTestFiles: async () => [],
    grepFiles: async () => []
  }
  return {
    engine,
    gates,
    queueGate: (...next: GateRecord['result'][]) => {
      results.push(...next)
    },
    setChanged: (fn: typeof changedFor) => {
      changedFor = fn
    },
    setCommits: (fn: typeof commitsFor) => {
      commitsFor = fn
    }
  }
}

/** A seeded graph stage with a fake worker and gate engine; `pass` runs one scheduling pass. */
export async function createRig(
  h: Harness,
  options: { config?: Partial<TaskGraphStageConfig> } = {}
) {
  await seedGraphRun(h, options)
  h.gitDirty.set(h.apiDir, false)
  const ctx = runtimeCtx(h)
  const worker = createFakeWorker(h)
  const engine = createFakeEngine()
  return {
    ctx,
    worker,
    engine,
    submit: (tasks: TaskSpec[]) => submitTaskGraph(ctx, undefined, { tasks }, ORCH_CALLER),
    pass: (extra: TaskGraphPassOptions = {}) =>
      runPass(ctx, WS_ID, GRAPH_STAGE, worker.worker, { engine: engine.engine, ...extra })
  }
}

export { MEMBER_API, MEMBER_FOLDER }
