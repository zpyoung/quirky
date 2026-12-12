import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { PipelineRuntimeContext } from './pipeline-context'
import {
  createHarness,
  MEMBER_API,
  MEMBER_WEB,
  ORCH_CALLER,
  USER_CALLER
} from './pipeline-test-harness'
import { bindPeerTaskPort } from './scoped-worker-peer-client'
import {
  amendTaskGraph,
  applyStalledSettlement,
  recordRework,
  submitTaskGraph,
  taskAction
} from './task-graph-ops'
import {
  createRig,
  graphOf,
  GRAPH_STAGE,
  memberOf,
  patchGraph,
  recordOf,
  runningRecord,
  seedGraphRun,
  signalKinds,
  statusOf,
  task,
  WS_ID,
  runtimeCtx,
  type Harness
} from './task-graph-test-fixtures'

let h: Harness

beforeEach(() => {
  h = createHarness()
})

afterEach(() => h.cleanup())

function storedGraph() {
  return h.getWorkstream().pipelineRun?.stages[GRAPH_STAGE]?.taskGraph
}

async function sessionsRunning(rig: Awaited<ReturnType<typeof createRig>>, tasks: string[]) {
  await rig.pass()
  expect(tasks.every((id) => statusOf(h, id) === 'running')).toBe(true)
}

describe('submitTaskGraph', () => {
  it('stores pending records, seeds green from HEAD and signals the projected shape', async () => {
    const rig = await createRig(h)
    await rig.submit([
      task('A'),
      task('B', { dependsOn: ['A'] }),
      task('C', { orderAfter: ['A'] }),
      task('D', { dependsOn: ['B'] })
    ])

    const graph = graphOf(h)
    expect(Object.values(graph.records).map((record) => record.status)).toEqual([
      'pending',
      'pending',
      'pending',
      'pending'
    ])
    expect(graph).toMatchObject({
      revision: 1,
      approval: 'not-required',
      greenByMember: { [MEMBER_API]: 'head_api_1' },
      integrationHeadByMember: { [MEMBER_API]: 'head_api_1' }
    })
    const accepted = h.signals.find((entry) => entry.signal.kind === 'stage-graph-accepted')
    expect(accepted?.signal.summary).toContain('4 tasks, 2 dependency edges, 1 ordering edges')
    expect(accepted?.signal.summary).toContain('critical path 3')
    expect(accepted?.signal.summary).toContain('checkpoint subjects [A, B]')
    expect(accepted?.signal.summary).toContain('peak width 2 of 4')
  })

  it('files a graph-approval decision and waits when the stage requires approval', async () => {
    const rig = await createRig(h, { config: { requireGraphApproval: true } })
    await rig.submit([task('A')])

    expect(graphOf(h).approval).toBe('pending')
    const decision = (h.getWorkstream().decisions ?? []).find(
      (entry) => entry.stage?.kind === 'graph-approval'
    )
    expect(decision?.options.map((option) => option.id)).toEqual(['approve', 'stop'])
  })

  it.each([
    ['a cycle', [task('A', { dependsOn: ['B'] }), task('B', { dependsOn: ['A'] })], 'cycle'],
    ['a missing field', [task('A', { acceptance: [] })], 'missing_field'],
    ['an unknown member', [task('A', { memberKey: 'worktree:nope' })], 'unknown_member'],
    ['an unknown dependency', [task('A', { dependsOn: ['Z'] })], 'unknown_dependency']
  ])('refuses %s and leaves state unchanged', async (_name, tasks, code) => {
    const rig = await createRig(h)

    await expect(rig.submit(tasks)).rejects.toMatchObject({
      reason: 'invalid_task_graph',
      data: { issues: [expect.objectContaining({ code })] }
    })

    expect(storedGraph()).toBeNull()
    expect(signalKinds(h)).not.toContain('stage-graph-accepted')
  })

  it('refuses a dirty member at open', async () => {
    const rig = await createRig(h)
    h.gitDirty.set(h.apiDir, true)

    await expect(rig.submit([task('A')])).rejects.toMatchObject({
      reason: 'member_dirty_at_open',
      data: { memberKeys: [MEMBER_API] }
    })
    expect(storedGraph()).toBeNull()
  })

  it('refuses callers other than the orchestrator, a second submit, other stage kinds and no stage', async () => {
    const rig = await createRig(h)

    await expect(
      submitTaskGraph(rig.ctx, WS_ID, { tasks: [task('A')] }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    await rig.submit([task('A')])
    await expect(rig.submit([task('B')])).rejects.toMatchObject({
      reason: 'graph_already_submitted'
    })

    await seedGraphRun(h, { kind: 'standard' })
    await expect(rig.submit([task('A')])).rejects.toMatchObject({ reason: 'wrong_stage_kind' })

    await h.mutateWorkstream((draft) => {
      draft.pipelineRun = null
    })
    await expect(rig.submit([task('A')])).rejects.toMatchObject({ reason: 'stage_not_active' })
  })
})

describe('amendTaskGraph', () => {
  it('adds tasks and revises or reclassifies pending ones, recording each change', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A'), task('B', { orderAfter: ['A'] })])

    await amendTaskGraph(
      rig.ctx,
      undefined,
      {
        add: [task('C', { dependsOn: ['B'] })],
        revise: [{ id: 'B', contract: 'Build B differently' }],
        reclassify: [{ from: 'A', to: 'B', as: 'dependency' }]
      },
      ORCH_CALLER
    )

    const graph = graphOf(h)
    expect(graph.revision).toBe(2)
    expect(graph.tasks.find((entry) => entry.id === 'B')).toMatchObject({
      contract: 'Build B differently',
      dependsOn: ['A'],
      orderAfter: []
    })
    expect(graph.records['C']?.status).toBe('pending')
    expect(graph.amendments.map((entry) => entry.summary)).toEqual([
      'added C',
      'revised B (contract)',
      'reclassified A -> B as dependency'
    ])
  })

  it('applies the widen floor rules to a revised scope', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T1', { scopeFiles: ['src/shared.ts'] }), task('T7')])
    await patchGraph(h, (graph) => {
      graph.records['T1'] = runningRecord('T1')
      const record = graph.records['T7']
      if (record) {
        record.base = 'head_api_0'
      }
    })
    rig.engine.setChanged(() => ['src/reg.ts'])
    const revise = (scopeFiles: string[]) =>
      amendTaskGraph(
        rig.ctx,
        undefined,
        { revise: [{ id: 'T7', scopeFiles }] },
        ORCH_CALLER,
        rig.engine.engine
      )

    await expect(revise(['src/T7.ts', 'src/shared.ts'])).rejects.toMatchObject({
      reason: 'widen_locked'
    })
    await expect(revise(['src/T7.ts', 'src/reg.ts'])).rejects.toMatchObject({
      reason: 'widen_changed_on_green',
      data: { paths: ['src/reg.ts'] }
    })

    expect(graphOf(h).tasks.find((entry) => entry.id === 'T7')?.scopeFiles).toEqual(['src/T7.ts'])
    expect(graphOf(h).revision).toBe(1)
  })

  it('seeds green and integration heads for a git member no earlier task used', async () => {
    h.cleanup()
    h = createHarness({ members: [memberOf(MEMBER_API), memberOf(MEMBER_WEB)] })
    const rig = await createRig(h)
    await rig.submit([task('A')])
    expect(graphOf(h).greenByMember[MEMBER_WEB]).toBeUndefined()

    await amendTaskGraph(
      rig.ctx,
      undefined,
      { add: [task('W', { memberKey: MEMBER_WEB })] },
      ORCH_CALLER
    )

    expect(graphOf(h)).toMatchObject({
      greenByMember: { [MEMBER_API]: 'head_api_1', [MEMBER_WEB]: 'head_web_1' },
      integrationHeadByMember: { [MEMBER_API]: 'head_api_1', [MEMBER_WEB]: 'head_web_1' }
    })
    await rig.pass()
    expect(rig.worker.dispatched.find((input) => input.taskId === 'W')?.base).toBe('head_web_1')
  })

  it('refuses to amend a task that is not pending', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A')])
    await sessionsRunning(rig, ['A'])

    await expect(
      amendTaskGraph(rig.ctx, undefined, { revise: [{ id: 'A', contract: 'new' }] }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'task_not_pending' })
    await expect(
      amendTaskGraph(rig.ctx, undefined, { revise: [{ id: 'Z', contract: 'new' }] }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'task_not_found' })
  })

  it('re-validates the amended graph and leaves state unchanged on a cycle', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A'), task('B', { dependsOn: ['A'] })])

    await expect(
      amendTaskGraph(rig.ctx, undefined, { revise: [{ id: 'A', dependsOn: ['B'] }] }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'invalid_task_graph' })

    expect(graphOf(h).revision).toBe(1)
    expect(graphOf(h).amendments).toEqual([])
  })

  it('refuses when the pipeline run changed between the read and the commit', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A')])
    const swapping: PipelineRuntimeContext = {
      ...rig.ctx,
      deps: {
        ...rig.ctx.deps,
        workstreams: {
          ...rig.ctx.deps.workstreams,
          mutate: async (id: string, change: (draft: Workstream) => void) => {
            await h.mutateWorkstream((draft) => {
              if (draft.pipelineRun) {
                draft.pipelineRun.id = 'run_other'
              }
            })
            return rig.ctx.deps.workstreams.mutate(id, change)
          }
        }
      }
    }

    await expect(
      amendTaskGraph(swapping, undefined, { add: [task('B')] }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'pipeline_run_changed' })
  })
})

describe('taskAction widen', () => {
  async function stoppedForScope(
    rig: Awaited<ReturnType<typeof createRig>>,
    others: string[] = []
  ) {
    rig.worker.script('T7', { outcome: 'scope-violation', outside: ['src/reg.ts'] })
    await rig.pass()
    rig.worker.finish('T7')
    await rig.pass()
    expect(statusOf(h, 'T7')).toBe('stopped')
    expect(others.every((id) => statusOf(h, id) === 'running')).toBe(true)
  }

  const widen = (rig: Awaited<ReturnType<typeof createRig>>, addScope: string[]) =>
    taskAction(
      rig.ctx,
      undefined,
      { taskId: 'T7', action: 'widen', addScope, reason: 'needs registration' },
      ORCH_CALLER,
      rig.engine.engine
    )

  it('SC-2: extends the scope, returns the task to pending and redispatches it from green', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T7')])
    rig.engine.setChanged(() => [])
    await stoppedForScope(rig)

    await widen(rig, ['src/reg.ts'])

    expect(statusOf(h, 'T7')).toBe('pending')
    expect(graphOf(h).tasks[0]?.scopeFiles).toEqual(['src/T7.ts', 'src/reg.ts'])
    expect(graphOf(h).amendments.at(-1)?.summary).toContain('widened T7 by src/reg.ts')

    await rig.pass()

    expect(rig.worker.discarded.map((record) => record.worktreePath)).toEqual(['/wt/T7-a1'])
    expect(rig.worker.dispatched.at(-1)).toMatchObject({
      taskId: 'T7',
      attempt: 1,
      scopeFiles: ['src/T7.ts', 'src/reg.ts']
    })
    expect(statusOf(h, 'T7')).toBe('running')
  })

  it('SC-3: refuses a file that changed on green since the task forked', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T7')])
    await stoppedForScope(rig)
    rig.engine.setChanged(() => ['src/reg.ts'])

    await expect(widen(rig, ['src/reg.ts'])).rejects.toMatchObject({
      reason: 'widen_changed_on_green',
      data: { paths: ['src/reg.ts'] }
    })

    expect(statusOf(h, 'T7')).toBe('stopped')
    expect(graphOf(h).tasks[0]?.scopeFiles).toEqual(['src/T7.ts'])
    expect(graphOf(h).amendments).toEqual([])
  })

  it('refuses a file that running or accepted work holds', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T1', { scopeFiles: ['src/shared.ts'] }), task('T7')])
    rig.engine.setChanged(() => [])
    await stoppedForScope(rig, ['T1'])

    await expect(widen(rig, ['src/shared.ts'])).rejects.toMatchObject({
      reason: 'widen_locked',
      data: { paths: ['src/shared.ts'] }
    })
    expect(statusOf(h, 'T7')).toBe('stopped')
  })

  it('refuses a running task, needs a path to widen, and refuses an unknown task', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T7')])
    await rig.pass()

    await expect(widen(rig, ['src/reg.ts'])).rejects.toMatchObject({ reason: 'task_not_pending' })
    await taskAction(
      rig.ctx,
      undefined,
      { taskId: 'T7', action: 'stop', reason: 'hold on' },
      ORCH_CALLER
    )
    await expect(widen(rig, [])).rejects.toMatchObject({ reason: 'widen_scope_required' })
    await expect(
      taskAction(
        rig.ctx,
        undefined,
        { taskId: 'Z', action: 'drop', reason: 'x' },
        ORCH_CALLER,
        rig.engine.engine
      )
    ).rejects.toMatchObject({ reason: 'task_not_found' })
  })
})

describe('taskAction drop, stop and redispatch', () => {
  it('drops the task and its dependency-edge dependents, discards its worktree, and frees ordering successors', async () => {
    const rig = await createRig(h)
    await rig.submit([
      task('A'),
      task('B', { dependsOn: ['A'] }),
      task('C', { orderAfter: ['A'] }),
      task('D')
    ])
    await sessionsRunning(rig, ['A', 'D'])

    await taskAction(
      rig.ctx,
      undefined,
      { taskId: 'A', action: 'drop', reason: 'not needed' },
      ORCH_CALLER
    )

    expect(['A', 'B', 'C', 'D'].map((id) => statusOf(h, id))).toEqual([
      'dropped',
      'dropped',
      'pending',
      'running'
    ])
    expect(h.stoppedSessions).toEqual(['sess_A-a1'])

    await rig.pass()

    expect(rig.worker.discarded.map((record) => record.worktreePath)).toEqual(['/wt/A-a1'])
    expect(recordOf(h, 'A').worktreePath).toBeNull()
    expect(statusOf(h, 'C')).toBe('running')
  })

  it('stops a running task, keeping its worktree, and redispatches a stopped one with a revised contract', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A')])
    await sessionsRunning(rig, ['A'])

    await taskAction(
      rig.ctx,
      undefined,
      { taskId: 'A', action: 'stop', reason: 'wrong approach' },
      ORCH_CALLER
    )
    expect(statusOf(h, 'A')).toBe('stopped')
    expect(recordOf(h, 'A').stopReason).toBe('wrong approach')
    expect(recordOf(h, 'A').worktreePath).toBe('/wt/A-a1')

    await taskAction(
      rig.ctx,
      undefined,
      { taskId: 'A', action: 'redispatch', contract: 'Build A the new way', reason: 'retry' },
      ORCH_CALLER
    )
    await rig.pass()

    expect(rig.worker.dispatched.at(-1)).toMatchObject({
      taskId: 'A',
      attempt: 1,
      contract: 'Build A the new way'
    })
  })

  it('refuses callers other than the orchestrator', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A')])

    await expect(
      taskAction(runtimeCtx(h), WS_ID, { taskId: 'A', action: 'drop', reason: 'x' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
  })
})

describe('recordRework', () => {
  async function withCheckpoint() {
    const rig = await createRig(h)
    await rig.submit([task('T2'), task('T4', { dependsOn: ['T2'] })])
    await patchGraph(h, (graph) => {
      graph.checkpoints.push({
        id: 'cp1',
        base: 'a',
        head: 'b',
        covers: ['T2'],
        holds: ['T4'],
        status: 'reviewing',
        round: null
      })
    })
    return rig
  }

  it('records a supersede ruling by the orchestrator against an open checkpoint', async () => {
    const rig = await withCheckpoint()

    await recordRework(
      rig.ctx,
      undefined,
      { checkpointId: 'cp1', taskId: 'T4', supersede: true, reason: 'consumes the renamed field' },
      ORCH_CALLER
    )

    expect(recordOf(h, 'T4').reworkRulings).toEqual([
      {
        checkpointId: 'cp1',
        ruling: 'supersede',
        reason: 'consumes the renamed field',
        by: 'orchestrator'
      }
    ])
  })

  it('refuses unknown or closed checkpoints, unknown tasks, and merged tasks', async () => {
    const rig = await withCheckpoint()
    const rework = (checkpointId: string, taskId: string) =>
      recordRework(
        rig.ctx,
        undefined,
        { checkpointId, taskId, supersede: true, reason: 'x' },
        ORCH_CALLER
      )

    await expect(rework('cp9', 'T4')).rejects.toMatchObject({ reason: 'checkpoint_not_found' })
    await expect(rework('cp1', 'T9')).rejects.toMatchObject({ reason: 'task_not_found' })
    await patchGraph(h, (graph) => {
      const record = graph.records['T4']
      if (record) {
        record.status = 'merged'
      }
    })
    await expect(rework('cp1', 'T4')).rejects.toMatchObject({ reason: 'task_not_pending' })
    await patchGraph(h, (graph) => {
      const checkpoint = graph.checkpoints[0]
      if (checkpoint) {
        checkpoint.status = 'closed'
      }
    })
    await expect(rework('cp1', 'T2')).rejects.toMatchObject({ reason: 'checkpoint_not_open' })
  })
})

describe('applyStalledSettlement', () => {
  it('drops only stopped tasks and their dependents on drop, and wakes the orchestrator on retry', async () => {
    const rig = await createRig(h)
    await rig.submit([task('X'), task('Y', { dependsOn: ['X'] }), task('Z')])
    await patchGraph(h, (graph) => {
      const record = graph.records['X']
      if (record) {
        record.status = 'stopped'
      }
    })

    await applyStalledSettlement(rig.ctx, WS_ID, GRAPH_STAGE, 'retry')
    expect(h.signals.some((entry) => entry.signal.subject.includes('stalled-retry'))).toBe(true)
    expect(statusOf(h, 'X')).toBe('stopped')

    await applyStalledSettlement(rig.ctx, WS_ID, GRAPH_STAGE, 'drop')
    expect(['X', 'Y', 'Z'].map((id) => statusOf(h, id))).toEqual(['dropped', 'dropped', 'pending'])
  })
})

describe('taskAction complete', () => {
  async function remoteRig() {
    h.cleanup()
    h = createHarness({ members: [memberOf(MEMBER_API), memberOf(MEMBER_WEB, 'remote-1')] })
    return createRig(h)
  }
  const complete = (rig: Awaited<ReturnType<typeof createRig>>, taskId: string, head?: string) =>
    taskAction(
      rig.ctx,
      undefined,
      { taskId, action: 'complete', reason: 'done on the host', ...(head ? { head } : {}) },
      ORCH_CALLER
    )

  it('runs a task on a host without peer tasks as remote-serial and wakes the orchestrator', async () => {
    const rig = await remoteRig()
    await rig.submit([task('R1', { memberKey: MEMBER_WEB })])

    await rig.pass()

    expect(recordOf(h, 'R1')).toMatchObject({
      status: 'running',
      degraded: 'remote-serial',
      sessionId: null
    })
    expect(rig.worker.dispatched).toEqual([])
    expect(
      h.signals.some(
        (entry) =>
          entry.signal.kind === 'stage-task-returned' &&
          entry.signal.subject.endsWith('R1:remote-serial')
      )
    ).toBe(true)
  })

  it('merges the task with the reported head and unblocks a dependent', async () => {
    const rig = await remoteRig()
    await rig.submit([task('R1', { memberKey: MEMBER_WEB }), task('L1', { dependsOn: ['R1'] })])
    await rig.pass()
    expect(statusOf(h, 'L1')).toBe('pending')

    await complete(rig, 'R1', 'abc123')

    expect(recordOf(h, 'R1')).toMatchObject({ status: 'merged', mergeCommit: 'abc123' })
    await rig.pass()
    expect(rig.worker.dispatchedIds()).toEqual(['L1#1'])
    expect(rig.engine.gates).toEqual([])
  })

  it('accepts a completion without a head', async () => {
    const rig = await remoteRig()
    await rig.submit([task('R1', { memberKey: MEMBER_WEB })])
    await rig.pass()

    await complete(rig, 'R1')

    expect(recordOf(h, 'R1')).toMatchObject({ status: 'merged', mergeCommit: null })
  })

  it('refuses a local task and a remote task that is not running', async () => {
    const rig = await remoteRig()
    await rig.submit([task('L1'), task('R1', { memberKey: MEMBER_WEB, dependsOn: ['L1'] })])
    await rig.pass()

    await expect(complete(rig, 'L1')).rejects.toMatchObject({ reason: 'task_not_remote_serial' })
    await expect(complete(rig, 'R1')).rejects.toMatchObject({ reason: 'task_not_remote_serial' })
    expect(statusOf(h, 'L1')).toBe('running')
  })

  it('is orchestrator-only', async () => {
    const rig = await remoteRig()
    await rig.submit([task('R1', { memberKey: MEMBER_WEB })])
    await rig.pass()

    await expect(
      taskAction(rig.ctx, WS_ID, { taskId: 'R1', action: 'complete', reason: 'x' }, USER_CALLER)
    ).rejects.toBeDefined()
    expect(statusOf(h, 'R1')).toBe('running')
  })
})

describe('widening a task on a remote member', () => {
  async function peerWidenRig(call: () => Promise<unknown>) {
    h.cleanup()
    h = createHarness({ members: [memberOf(MEMBER_API), memberOf(MEMBER_WEB, 'runtime:env-1')] })
    const peerCall = vi.fn((..._args: unknown[]) => call())
    bindPeerTaskPort({ supportsPeerTasks: async () => true, call: peerCall })
    const rig = await createRig(h)
    await rig.submit([task('W1', { memberKey: MEMBER_WEB })])
    await patchGraph(h, (graph) => {
      graph.greenByMember[MEMBER_WEB] = 'green_web'
      graph.integrationHeadByMember[MEMBER_WEB] = 'green_web'
      const record = graph.records['W1']
      if (record) {
        record.base = 'base_web'
      }
    })
    const revise = () =>
      amendTaskGraph(
        rig.ctx,
        undefined,
        { revise: [{ id: 'W1', scopeFiles: ['src/W1.ts', 'src/reg.ts'] }] },
        ORCH_CALLER
      )
    return { peerCall, revise }
  }

  afterEach(() => bindPeerTaskPort(null))

  it('reads the changed paths from the peer', async () => {
    const { peerCall, revise } = await peerWidenRig(async () => ['src/reg.ts'])

    await expect(revise()).rejects.toMatchObject({ reason: 'widen_changed_on_green' })

    expect(peerCall).toHaveBeenCalledWith(
      'env-1',
      MEMBER_WEB,
      'changed-paths',
      { base: 'base_web', to: 'green_web', paths: ['src/reg.ts'] },
      undefined
    )
  })

  it('refuses the widen when the peer read fails instead of reading it as unchanged', async () => {
    const { revise } = await peerWidenRig(async () => {
      throw new Error('peer unreachable')
    })

    await expect(revise()).rejects.toMatchObject({ reason: 'scoped_worker_unavailable' })
    expect(graphOf(h).tasks.find((entry) => entry.id === 'W1')?.scopeFiles).toEqual(['src/W1.ts'])
  })
})
