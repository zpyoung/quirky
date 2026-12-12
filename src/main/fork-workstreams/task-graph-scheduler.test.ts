import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeFinding } from './lens-round-test-fixtures'
import { submitFixPackets, submitRulings } from './lens-round'
import {
  createHarness,
  MEMBER_API,
  MEMBER_FOLDER,
  MEMBER_WEB,
  ORCH_CALLER
} from './pipeline-test-harness'
import type { ScopedWorker } from './scoped-worker'
import { applyStalledSettlement, taskAction } from './task-graph-ops'
import { runPass } from './task-graph-scheduler'
import { bindPeerTaskPort, parsePeerPath, peerMemberPath } from './scoped-worker-peer-client'
import {
  acceptanceFailure,
  CHECKPOINT_LENSES,
  createRig,
  graphOf,
  GRAPH_STAGE,
  memberOf,
  patchGraph,
  recordOf,
  reportCheckpointLens,
  signalKinds,
  statusOf,
  task,
  WS_ID,
  type Harness
} from './task-graph-test-fixtures'

let h: Harness

beforeEach(() => {
  h = createHarness()
})

afterEach(() => h.cleanup())

function stalledDecisions() {
  return (h.getWorkstream().decisions ?? []).filter(
    (decision) => decision.stage?.kind === 'stage-stalled' && decision.state !== 'settled'
  )
}

function graphStageState() {
  const state = h.getWorkstream().pipelineRun?.stages[GRAPH_STAGE]
  if (!state) {
    throw new Error('no stage state')
  }
  return state
}

describe('dispatch', () => {
  it('dispatches by longest downstream path, then plan order, up to the width, and records the slot wait', async () => {
    const rig = await createRig(h, { config: { width: 2 } })
    await rig.submit([
      task('D1'),
      task('A'),
      task('B', { dependsOn: ['A'] }),
      task('C', { dependsOn: ['B'] }),
      task('D2')
    ])

    await rig.pass()

    expect(rig.worker.dispatchedIds()).toEqual(['A#1', 'D1#1'])
    expect(rig.worker.dispatched.every((input) => input.base === 'head_api_1')).toBe(true)
    expect(recordOf(h, 'D2').waitingForSlotSince).not.toBeNull()
    expect(recordOf(h, 'A').waitingForSlotSince).toBeNull()
    expect(signalKinds(h)).toContain('stage-slot-wait')
    expect(graphStageState().sessions.map((binding) => binding.role)).toEqual(['work', 'work'])
  })

  it('keeps a ready task off files that running work holds', async () => {
    const rig = await createRig(h)
    await rig.submit([
      task('T1', { scopeFiles: ['src/shared.ts'] }),
      task('T2', { scopeFiles: ['src/shared.ts'] })
    ])

    await rig.pass()

    expect(rig.worker.dispatchedIds()).toEqual(['T1#1'])
    expect(statusOf(h, 'T2')).toBe('pending')
    expect(recordOf(h, 'T2').waitingForSlotSince).toBeNull()
  })

  it('dispatches nothing until a required graph approval is granted', async () => {
    const rig = await createRig(h, { config: { requireGraphApproval: true } })
    await rig.submit([task('T1')])

    await rig.pass()
    expect(rig.worker.dispatched).toHaveLength(0)

    await patchGraph(h, (graph) => {
      graph.approval = 'approved'
    })
    await rig.pass()
    expect(rig.worker.dispatchedIds()).toEqual(['T1#1'])
  })

  it('records a failed launch as a stopped task and still dispatches the rest', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T1'), task('T2')])
    rig.worker.failDispatchFor('T1')

    await rig.pass()

    expect(statusOf(h, 'T1')).toBe('stopped')
    expect(recordOf(h, 'T1').stopReason).toContain('launcher down')
    expect(statusOf(h, 'T2')).toBe('running')
  })

  it('runs overlapping calls as one pass at a time, queueing a single rerun', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T1')])
    const slow: ScopedWorker = {
      ...rig.worker.worker,
      dispatch: async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return rig.worker.worker.dispatch(input)
      }
    }
    const options = { engine: rig.engine.engine }

    await Promise.all([
      runPass(rig.ctx, WS_ID, GRAPH_STAGE, slow, options),
      runPass(rig.ctx, WS_ID, GRAPH_STAGE, slow, options),
      runPass(rig.ctx, WS_ID, GRAPH_STAGE, slow, options)
    ])

    expect(rig.worker.dispatchedIds()).toEqual(['T1#1'])
  })
})

describe('audit and retry', () => {
  it('retries an acceptance failure once in the same worktree, then stops the task', async () => {
    const rig = await createRig(h)
    await rig.submit([task('X')])
    rig.worker.script('X', acceptanceFailure('test-X'), acceptanceFailure('test-X'))
    await rig.pass()
    rig.worker.finish('X')

    await rig.pass()

    expect(rig.worker.dispatchedIds()).toEqual(['X#1', 'X#2'])
    const retry = rig.worker.dispatched[1]
    expect(retry?.record?.worktreePath).toBe('/wt/X-a1')
    expect(retry?.contract).toContain('Failed command: test-X')
    expect(retry?.contract).toContain('boom')
    expect(statusOf(h, 'X')).toBe('running')

    rig.worker.finish('X', 2)
    await rig.pass()

    expect(statusOf(h, 'X')).toBe('stopped')
    expect(recordOf(h, 'X').stopReason).toContain('acceptance failed')
    expect(rig.worker.dispatched).toHaveLength(2)
    expect(signalKinds(h)).toContain('stage-task-stopped')
    expect(h.getWorkstream().activity.some((entry) => entry.kind === 'stage-task-stopped')).toBe(
      true
    )
  })

  it.each([
    [{ outcome: 'head-moved' as const }, 'committed'],
    [{ outcome: 'scope-violation' as const, outside: ['src/other.ts'] }, 'src/other.ts'],
    [{ outcome: 'tree-mismatch' as const }, 'audited']
  ])('stops a %o violation at once without a retry', async (result, reason) => {
    const rig = await createRig(h)
    await rig.submit([task('X')])
    rig.worker.script('X', result)
    await rig.pass()
    rig.worker.finish('X')

    await rig.pass()

    expect(statusOf(h, 'X')).toBe('stopped')
    expect(recordOf(h, 'X').stopReason).toContain(reason)
    expect(rig.worker.dispatched).toHaveLength(1)
    expect(signalKinds(h)).toContain('stage-task-stopped')
  })

  it('treats a running record as returned when the monitor reports its session idle', async () => {
    const rig = await createRig(h)
    await rig.submit([task('X')])
    await rig.pass()

    await rig.pass({ returnedSessionIds: new Set(['sess_X-a1']) })

    expect(statusOf(h, 'X')).toBe('merged')
  })
})

describe('stalled stage', () => {
  it('files one stage-stalled decision when nothing can run, and drops the blocker and its dependents on settlement', async () => {
    const rig = await createRig(h)
    await rig.submit([task('X'), task('Y', { dependsOn: ['X'] }), task('Z')])
    rig.worker.script('X', { outcome: 'head-moved' })
    await rig.pass()
    rig.worker.finish('X')
    rig.worker.finish('Z')

    await rig.pass()
    await rig.pass()

    const decisions = stalledDecisions()
    expect(decisions).toHaveLength(1)
    expect(decisions[0]?.options.map((option) => option.id)).toEqual(['retry', 'drop', 'stop'])
    expect(decisions[0]?.question).toContain('X')

    await applyStalledSettlement(rig.ctx, WS_ID, GRAPH_STAGE, 'drop')

    expect(statusOf(h, 'X')).toBe('dropped')
    expect(statusOf(h, 'Y')).toBe('dropped')
    expect(statusOf(h, 'Z')).toBe('merged')
  })
})

describe('merge gate', () => {
  it('holds green on a red gate, never reruns it, and files a stalled decision', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A'), task('B')])
    rig.engine.queueGate('failed')
    await rig.pass()
    rig.worker.finish('A')
    rig.worker.finish('B')

    await rig.pass()

    const graph = graphOf(h)
    expect(graph.greenByMember[MEMBER_API]).toBe('head_api_1')
    expect(graph.integrationHeadByMember[MEMBER_API]).toBe('merge_2')
    expect(graph.gates).toHaveLength(1)
    expect(graph.gates[0]).toMatchObject({
      kind: 'merge',
      result: 'failed',
      failedCommand: 'test-A'
    })
    expect(signalKinds(h)).toContain('stage-merge-gate')
    expect(stalledDecisions()).toHaveLength(1)

    await rig.pass()
    expect(graphOf(h).gates).toHaveLength(1)
    expect(rig.engine.gates).toHaveLength(1)
  })

  it('pauses merges on a dirty main tree, wakes the orchestrator, and resumes once it is clean again', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A'), task('B')])
    rig.worker.scriptMerge('A', { error: 'main-tree-dirty' })
    await rig.pass()
    rig.worker.finish('A')

    await rig.pass()

    expect(graphOf(h).mainTreePaused).toBe(true)
    expect(statusOf(h, 'A')).toBe('accepted')
    expect(signalKinds(h)).toContain('stage-main-tree-paused')

    h.gitDirty.set(h.apiDir, true)
    rig.worker.finish('B')
    await rig.pass()
    expect(graphOf(h).mainTreePaused).toBe(true)
    expect(statusOf(h, 'B')).toBe('accepted')
    expect(stalledDecisions()).toHaveLength(1)

    h.gitDirty.set(h.apiDir, false)
    rig.worker.scriptMerge('A', null)
    await rig.pass()

    expect(graphOf(h).mainTreePaused).toBe(false)
    expect(statusOf(h, 'A')).toBe('merged')
    expect(statusOf(h, 'B')).toBe('merged')
    expect(graphOf(h).greenByMember[MEMBER_API]).toBe('merge_2')
  })

  it('stops a task whose branch moved after the audit and wakes the orchestrator', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A')])
    rig.worker.scriptMerge('A', { error: 'branch-moved' })
    await rig.pass()
    rig.worker.finish('A')

    await rig.pass()

    expect(statusOf(h, 'A')).toBe('stopped')
    expect(recordOf(h, 'A').stopReason).toContain('branch moved')
    expect(signalKinds(h)).toContain('stage-task-stopped')
    expect(graphOf(h).mainTreePaused).toBe(false)
  })

  it('gates the acceptance of every task merged in the pass even when the net diff is empty', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A'), task('B')])
    rig.engine.setChanged(() => [])
    rig.engine.setCommits(() => ['merge_1', 'merge_2'])
    await rig.pass()
    rig.worker.finish('A')
    rig.worker.finish('B')

    await rig.pass()

    expect(rig.engine.gates[0]?.commands).toEqual(['test-A', 'test-B'])
    expect(graphOf(h).greenByMember[MEMBER_API]).toBe('merge_2')
  })

  it('stops a task whose merge conflicts instead of resolving it', async () => {
    const rig = await createRig(h)
    await rig.submit([task('A')])
    rig.worker.scriptMerge('A', { error: 'conflict' })
    await rig.pass()
    rig.worker.finish('A')

    await rig.pass()

    expect(statusOf(h, 'A')).toBe('stopped')
    expect(recordOf(h, 'A').stopReason).toContain('conflict')
  })
})

describe('SC-1 through a checkpoint', () => {
  it('merges green, holds a dependent behind the checkpoint, then merges it as-is and passes the stage', async () => {
    const rig = await createRig(h)
    const tasks = [task('T1'), task('T2'), task('T4', { dependsOn: ['T1', 'T2'] })]
    await rig.submit(tasks)

    await rig.pass()
    expect(rig.worker.dispatchedIds()).toEqual(['T1#1', 'T2#1'])
    rig.worker.finish('T1')
    rig.worker.finish('T2')
    await rig.pass()

    expect(rig.worker.merged.map((entry) => entry.integrationHead)).toEqual([
      'head_api_1',
      'merge_1'
    ])
    expect(rig.engine.gates[0]?.commands).toEqual(['test-T1', 'test-T2'])
    expect(graphOf(h).greenByMember[MEMBER_API]).toBe('merge_2')
    expect(graphOf(h).checkpoints[0]).toMatchObject({
      id: 'cp1',
      covers: ['T1', 'T2'],
      holds: ['T4'],
      status: 'reviewing',
      base: 'head_api_1',
      head: 'merge_2'
    })
    expect(recordOf(h, 'T4').heldBy).toEqual(['cp1'])
    expect(h.launchedWorkers.filter((worker) => worker.role === 'check')).toHaveLength(2)
    expect(rig.worker.dispatchedIds()).toEqual(['T1#1', 'T2#1', 'T4#1'])
    expect(rig.worker.dispatched[2]?.base).toBe('merge_2')

    rig.worker.finish('T4')
    await rig.pass()
    expect(statusOf(h, 'T4')).toBe('accepted')

    await reportCheckpointLens(h, 'cp1', 'correctness', [makeFinding('C1', 'correctness')])
    await reportCheckpointLens(h, 'cp1', 'safety', [makeFinding('S1', 'safety')])
    const ruling = (findingId: string, decision: 'accept' | 'reject') => ({
      findingId,
      decision,
      effectiveSeverity: null,
      reason: 'ruled',
      by: 'orchestrator',
      at: 'T'
    })
    await submitRulings(
      rig.ctx,
      undefined,
      { checkpointId: 'cp1', rulings: [ruling('C1', 'accept'), ruling('S1', 'reject')] },
      ORCH_CALLER
    )
    await submitFixPackets(
      rig.ctx,
      undefined,
      {
        checkpointId: 'cp1',
        packets: [
          {
            id: 'P1',
            findingIds: ['C1'],
            scopeFiles: ['src/fix.ts'],
            acceptance: ['test-fix'],
            brief: 'Fix C1',
            memberKey: MEMBER_API
          }
        ],
        cast: { agent: 'claude', model: null, effort: null },
        width: 4,
        targets: {
          [MEMBER_API]: {
            member: memberOf(MEMBER_API),
            memberPath: h.apiDir,
            memberKind: 'git',
            base: 'merge_2'
          }
        }
      },
      ORCH_CALLER,
      rig.worker.worker
    )
    expect(rig.worker.dispatchedIds().at(-1)).toBe('cp1-r1-P1#1')

    rig.engine.setChanged((_from, _to, paths) => paths.filter((path) => path === 'src/fix.ts'))
    rig.worker.finish('cp1-r1-P1')
    await rig.pass()

    expect(rig.worker.merged.at(-1)?.taskId).toBe('cp1-r1-P1')
    expect(graphOf(h).gates.at(-1)).toMatchObject({
      kind: 'fix-batch',
      result: 'passed',
      commands: ['test-fix']
    })
    expect(graphOf(h).checkpoints[0]?.status).toBe('closed')
    expect(recordOf(h, 'T4').reworkRulings).toEqual([
      expect.objectContaining({ checkpointId: 'cp1', ruling: 'merge-as-is', by: 'quirky' })
    ])
    expect(statusOf(h, 'T4')).toBe('accepted')
    expect(signalKinds(h)).toEqual(
      expect.arrayContaining(['stage-fix-packet-merged', 'stage-checkpoint-closed'])
    )

    await rig.pass()

    expect(statusOf(h, 'T4')).toBe('merged')
    const finalGate = graphOf(h).gates.at(-1)
    expect(finalGate).toMatchObject({ kind: 'final', result: 'passed', base: 'head_api_1' })
    expect(finalGate?.commands.at(-1)).toBe('pnpm test')
    expect(graphStageState().status).toBe('passed')
    expect(JSON.parse(graphStageState().outputs['taskContracts'] ?? '[]')).toEqual(tasks)
    expect(h.getWorkstream().pipelineRun?.status).toBe('completed')
  })

  it('runs the whole configured gate when the final gate cannot read the changed paths', async () => {
    const rig = await createRig(h, {
      config: { checkpoints: { enabled: false, maxOpen: 2, lenses: CHECKPOINT_LENSES } }
    })
    rig.engine.setChanged(() => [])
    await rig.submit([task('T1')])
    await rig.pass()
    rig.worker.finish('T1')
    await rig.pass()
    expect(statusOf(h, 'T1')).toBe('merged')
    rig.engine.setChanged(() => {
      throw new Error('peer unreachable')
    })

    await rig.pass()

    expect(graphOf(h).gates.at(-1)).toMatchObject({
      kind: 'final',
      result: 'passed',
      commands: ['test-T1', 'pnpm test']
    })
  })

  it('closes a checkpoint on its own when every lens reports nothing', async () => {
    const rig = await createRig(h)
    rig.engine.setChanged(() => [])
    await rig.submit([task('T1'), task('T2', { dependsOn: ['T1'] })])
    await rig.pass()
    rig.worker.finish('T1')
    await rig.pass()
    expect(graphOf(h).checkpoints[0]?.status).toBe('reviewing')

    await reportCheckpointLens(h, 'cp1', 'correctness')
    await reportCheckpointLens(h, 'cp1', 'safety')
    rig.worker.finish('T2')
    await rig.pass()
    await rig.pass()

    expect(graphOf(h).checkpoints[0]?.status).toBe('closed')
    expect(statusOf(h, 'T2')).toBe('merged')
  })

  it('opens no more checkpoints than maxOpen allows', async () => {
    const rig = await createRig(h, {
      config: { checkpoints: { enabled: true, maxOpen: 1, lenses: CHECKPOINT_LENSES } }
    })
    await rig.submit([
      task('T1'),
      task('T2'),
      task('T3', { dependsOn: ['T1'] }),
      task('T4', { dependsOn: ['T2'] })
    ])
    await rig.pass()
    rig.worker.finish('T1')
    await rig.pass()
    rig.worker.finish('T2')
    await rig.pass()

    expect(graphOf(h).checkpoints.map((checkpoint) => checkpoint.id)).toEqual(['cp1'])
    expect(statusOf(h, 'T2')).toBe('merged')
  })
})

describe('folder members', () => {
  it('runs folder tasks one at a time, in place, with no merge or gate, while git tasks run in parallel', async () => {
    h.cleanup()
    h = createHarness({ members: [memberOf(MEMBER_API), memberOf(MEMBER_FOLDER)] })
    const rig = await createRig(h)
    await rig.submit([
      task('F1', { memberKey: MEMBER_FOLDER }),
      task('F2', { memberKey: MEMBER_FOLDER }),
      task('G1')
    ])

    await rig.pass()

    expect(rig.worker.dispatchedIds()).toEqual(['F1#1', 'G1#1'])
    expect(rig.worker.dispatched[0]?.memberKind).toBe('folder')
    expect(recordOf(h, 'F1').degraded).toBe('folder')
    rig.worker.finish('F1')
    rig.worker.finish('G1')

    await rig.pass()

    expect(statusOf(h, 'F1')).toBe('accepted')
    expect(statusOf(h, 'G1')).toBe('merged')
    expect(rig.worker.merged.map((entry) => entry.taskId)).toEqual(['G1'])
    expect(rig.worker.dispatchedIds()).toEqual(['F1#1', 'G1#1', 'F2#1'])
    rig.worker.finish('F2')

    await rig.pass()

    expect(rig.engine.gates.every((gate) => gate.memberKey === MEMBER_API)).toBe(true)
    expect(graphStageState().status).toBe('passed')
  })
})

describe('remote members without peer tasks', () => {
  async function remoteRig() {
    h.cleanup()
    h = createHarness({ members: [memberOf(MEMBER_API), memberOf(MEMBER_WEB, 'remote-1')] })
    return createRig(h)
  }
  const complete = (rig: Awaited<ReturnType<typeof createRig>>, taskId: string) =>
    taskAction(
      rig.ctx,
      undefined,
      { taskId, action: 'complete', reason: 'done on the host' },
      ORCH_CALLER
    )

  it('runs one remote-serial task per member at a time, beside local work', async () => {
    const rig = await remoteRig()
    await rig.submit([
      task('R1', { memberKey: MEMBER_WEB }),
      task('R2', { memberKey: MEMBER_WEB }),
      task('G1')
    ])

    await rig.pass()

    expect(statusOf(h, 'R1')).toBe('running')
    expect(statusOf(h, 'R2')).toBe('pending')
    expect(rig.worker.dispatchedIds()).toEqual(['G1#1'])
    await complete(rig, 'R1')

    await rig.pass()

    expect(recordOf(h, 'R2')).toMatchObject({ status: 'running', degraded: 'remote-serial' })
  })

  it('passes a stage whose members are all remote-serial without a final gate, and says so', async () => {
    const rig = await remoteRig()
    await rig.submit([task('R1', { memberKey: MEMBER_WEB })])
    await rig.pass()
    await complete(rig, 'R1')

    await rig.pass()

    expect(rig.engine.gates).toEqual([])
    expect(graphStageState().status).toBe('passed')
    expect(graphStageState().outputs.unauditedRemoteTasks).toContain('R1')
  })

  it('does not file a stall while a remote-serial task is running', async () => {
    const rig = await remoteRig()
    await rig.submit([task('R1', { memberKey: MEMBER_WEB })])

    await rig.pass()
    await rig.pass()

    expect(stalledDecisions()).toEqual([])
  })
})

describe('remote members on a host that can run peer tasks', () => {
  const PEER_HOST = 'runtime:env-1'
  const GREEN = 'head_web_1'

  async function peerRig(options: { supported: boolean; folder?: boolean; green?: boolean }) {
    h.cleanup()
    const remote = options.folder ? MEMBER_FOLDER : MEMBER_WEB
    h = createHarness({ members: [memberOf(MEMBER_API), memberOf(remote, PEER_HOST)] })
    bindPeerTaskPort({
      supportsPeerTasks: async () => options.supported,
      call: async () => {
        throw new Error('the fake worker never reaches the peer')
      }
    })
    const rig = await createRig(h)
    await rig.submit([task('R1', { memberKey: remote })])
    if (options.green !== false) {
      await patchGraph(h, (graph) => {
        graph.greenByMember[remote] = GREEN
        graph.integrationHeadByMember[remote] = GREEN
      })
    }
    return rig
  }

  afterEach(() => bindPeerTaskPort(null))

  it('dispatches the task through the scoped worker with a peer path, like a local git member', async () => {
    const rig = await peerRig({ supported: true })

    await rig.pass()

    expect(rig.worker.dispatched).toHaveLength(1)
    const [input] = rig.worker.dispatched
    expect(input).toMatchObject({ memberKind: 'git', base: GREEN, taskId: 'R1' })
    expect(parsePeerPath(input?.memberPath ?? '')).toMatchObject({
      environmentId: 'env-1',
      workspaceKey: MEMBER_WEB
    })
    expect(recordOf(h, 'R1')).toMatchObject({ status: 'running', degraded: null })
  })

  it('audits, merges and gates the peer member through its peer path', async () => {
    const rig = await peerRig({ supported: true })
    await rig.pass()
    rig.worker.finish('R1')

    await rig.pass()

    expect(statusOf(h, 'R1')).toBe('merged')
    expect(rig.engine.gates[0]).toMatchObject({
      memberKey: MEMBER_WEB,
      repoPath: peerMemberPath('env-1', MEMBER_WEB),
      kind: 'merge'
    })
    expect(graphOf(h).greenByMember[MEMBER_WEB]).toBe('merge_1')
  })

  it('runs the task serially under the orchestrator when the host lacks the capability', async () => {
    const rig = await peerRig({ supported: false })

    await rig.pass()

    expect(rig.worker.dispatched).toEqual([])
    expect(recordOf(h, 'R1')).toMatchObject({ status: 'running', degraded: 'remote-serial' })
  })

  it('keeps a folder member on a capable host remote-serial', async () => {
    const rig = await peerRig({ supported: true, folder: true })

    await rig.pass()

    expect(rig.worker.dispatched).toEqual([])
    expect(recordOf(h, 'R1')).toMatchObject({ status: 'running', degraded: 'remote-serial' })
  })

  it('runs serially when the peer head was unknown at submit, so there is no green to fork from', async () => {
    const rig = await peerRig({ supported: true, green: false })

    await rig.pass()

    expect(rig.worker.dispatched).toEqual([])
    expect(recordOf(h, 'R1')).toMatchObject({ status: 'running', degraded: 'remote-serial' })
  })
})

describe('queued passes', () => {
  it('gives the queued rerun the session that returned while the first pass ran', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T1')])

    const first = rig.pass()
    const second = rig.pass({ returnedSessionIds: new Set(['sess_T1-a1']) })
    await Promise.all([first, second])

    expect(statusOf(h, 'T1')).toBe('merged')
  })
})
