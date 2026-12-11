import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  TaskGraphRunState,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { makeFinding } from './lens-round-test-fixtures'
import { submitRulings } from './lens-round'
import { createHarness, MEMBER_API, ORCH_CALLER } from './pipeline-test-harness'
import { closeCheckpoint, openCheckpoint } from './task-graph-checkpoints'
import type { TaskGraphEngine } from './task-graph-engine'
import { newTaskRecord } from './task-graph-model'
import { recordRework } from './task-graph-ops'
import {
  createRig,
  graphOf,
  GRAPH_STAGE,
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

type Rig = Awaited<ReturnType<typeof createRig>>

function patchRecord(graph: TaskGraphRunState, id: string, patch: Partial<TaskRunRecord>): void {
  const record = graph.records[id]
  if (record) {
    Object.assign(record, patch)
  }
}

/** T2 merged and covered by cp1, which holds T4 (accepted) and T5 (running), both forked at g1. */
async function seedClosingCheckpoint(rig: Rig): Promise<void> {
  await rig.submit([
    task('T2'),
    task('T4', { dependsOn: ['T2'] }),
    task('T5', { dependsOn: ['T2'] })
  ])
  await patchGraph(h, (graph) => {
    graph.greenByMember[MEMBER_API] = 'g2'
    graph.integrationHeadByMember[MEMBER_API] = 'g2'
    patchRecord(graph, 'T2', { status: 'merged', mergeCommit: 'm2' })
    for (const [id, status] of [
      ['T4', 'accepted'],
      ['T5', 'running']
    ] as const) {
      patchRecord(graph, id, {
        status,
        attempt: 1,
        base: 'g1',
        headAtDispatch: 'g1',
        worktreePath: `/wt/${id}-a1`,
        branch: `quirky/${id}-a1`,
        sessionId: `sess_${id}-a1`,
        heldBy: ['cp1']
      })
    }
    graph.checkpoints.push({
      id: 'cp1',
      base: 'g0',
      head: 'g2',
      covers: ['T2'],
      holds: ['T4', 'T5'],
      status: 'fixing',
      round: {
        round: 1,
        mode: 'full',
        rangeBase: 'g0',
        rangeHead: 'g2',
        lenses: {},
        rulingsComplete: true,
        fixPackets: []
      }
    })
  })
}

function engineChanging(paths: string[]): Partial<TaskGraphEngine> {
  return {
    changedBetween: async (_repo, _from, _to, scope) => scope.filter((path) => paths.includes(path))
  }
}

const close = (rig: Rig, engine: Partial<TaskGraphEngine>) =>
  closeCheckpoint(rig.ctx, WS_ID, GRAPH_STAGE, 'cp1', rig.worker.worker, engine)

describe('closeCheckpoint', () => {
  it('SC-5: supersedes a held dependent whose scope a fix touched, and rules the rest merge-as-is', async () => {
    const rig = await createRig(h)
    await seedClosingCheckpoint(rig)

    await close(rig, engineChanging(['src/T4.ts']))

    expect(graphOf(h).checkpoints[0]?.status).toBe('closed')
    expect(rig.worker.discarded.map((record) => record.worktreePath)).toEqual(['/wt/T4-a1'])
    expect(recordOf(h, 'T4')).toMatchObject({
      status: 'pending',
      worktreePath: null,
      branch: null,
      sessionId: null,
      heldBy: [],
      reworkRulings: []
    })
    expect(recordOf(h, 'T5')).toMatchObject({ status: 'running', heldBy: [] })
    expect(recordOf(h, 'T5').reworkRulings).toEqual([
      expect.objectContaining({ checkpointId: 'cp1', ruling: 'merge-as-is', by: 'quirky' })
    ])
    expect(signalKinds(h)).toEqual(
      expect.arrayContaining(['stage-task-superseded', 'stage-checkpoint-closed'])
    )
    expect(
      h.getWorkstream().activity.some((entry) => entry.kind === 'stage-checkpoint-closed')
    ).toBe(true)
  })

  it("SC-5: supersedes a dependent on the orchestrator's contract ruling and stops its session", async () => {
    const rig = await createRig(h)
    await seedClosingCheckpoint(rig)
    await recordRework(
      rig.ctx,
      undefined,
      { checkpointId: 'cp1', taskId: 'T5', supersede: true, reason: 'consumes the renamed field' },
      ORCH_CALLER
    )

    await close(rig, engineChanging([]))

    expect(rig.worker.discarded.map((record) => record.worktreePath)).toEqual(['/wt/T5-a1'])
    expect(h.stoppedSessions).toEqual(['sess_T5-a1'])
    expect(statusOf(h, 'T5')).toBe('pending')
    expect(recordOf(h, 'T4').reworkRulings).toEqual([
      expect.objectContaining({ ruling: 'merge-as-is', by: 'quirky' })
    ])
    expect(statusOf(h, 'T4')).toBe('accepted')
  })

  it('is a no-op for a closed checkpoint and refuses an unknown one', async () => {
    const rig = await createRig(h)
    await seedClosingCheckpoint(rig)
    await close(rig, engineChanging([]))
    const discards = rig.worker.discarded.length

    await close(rig, engineChanging(['src/T4.ts']))

    expect(rig.worker.discarded).toHaveLength(discards)
    await expect(
      closeCheckpoint(rig.ctx, WS_ID, GRAPH_STAGE, 'cp9', rig.worker.worker)
    ).rejects.toMatchObject({ reason: 'checkpoint_not_found' })
  })

  it('leaves a superseded record for the scheduler to clean up when its discard fails', async () => {
    const rig = await createRig(h)
    await seedClosingCheckpoint(rig)
    let failing = true
    const flaky = {
      ...rig.worker.worker,
      discard: async (record: TaskRunRecord, repoPath: string) => {
        if (failing) {
          throw new Error('busy')
        }
        await rig.worker.worker.discard(record, repoPath)
      }
    }

    await closeCheckpoint(rig.ctx, WS_ID, GRAPH_STAGE, 'cp1', flaky, engineChanging(['src/T4.ts']))
    expect(statusOf(h, 'T4')).toBe('superseded')

    failing = false
    h.aliveSessions.add('sess_T5-a1')
    await rig.pass()

    expect(statusOf(h, 'T4')).toBe('running')
    expect(rig.worker.discarded.map((record) => record.worktreePath)).toEqual(['/wt/T4-a1'])
  })
})

describe('openCheckpoint', () => {
  async function seedMergedSubject(rig: Rig): Promise<void> {
    await rig.submit([task('T1'), task('T2', { dependsOn: ['T1'] })])
    await patchGraph(h, (graph) => {
      patchRecord(graph, 'T1', { status: 'merged', mergeCommit: 'm1' })
    })
  }

  it('holds the dependents and starts a standard-depth round of the checkpoint lenses', async () => {
    const rig = await createRig(h)
    await seedMergedSubject(rig)

    await openCheckpoint(rig.ctx, WS_ID, GRAPH_STAGE, {
      memberKey: MEMBER_API,
      base: 'a',
      head: 'b',
      covers: ['T1']
    })

    const checkpoint = graphOf(h).checkpoints[0]
    expect(checkpoint).toMatchObject({
      id: 'cp1',
      base: 'a',
      head: 'b',
      covers: ['T1'],
      holds: ['T2'],
      status: 'reviewing'
    })
    expect(Object.keys(checkpoint?.round?.lenses ?? {})).toEqual(['correctness', 'safety'])
    expect(recordOf(h, 'T2').heldBy).toEqual(['cp1'])
    const lensWorkers = h.launchedWorkers.filter((worker) => worker.role === 'check')
    expect(lensWorkers).toHaveLength(2)
    expect(lensWorkers.every((worker) => worker.readOnly)).toBe(true)
    expect(lensWorkers[0]?.brief).toContain('depth: standard')
    expect(lensWorkers[0]?.brief).toContain('git diff a..b')
    expect(lensWorkers[0]?.brief).toContain('Build T1')
    expect(signalKinds(h)).toContain('stage-checkpoint-opened')
  })

  it('removes the checkpoint and its holds again when a lens cannot launch', async () => {
    const rig = await createRig(h)
    await seedMergedSubject(rig)
    h.setOnLaunchWorker(() => {
      throw new Error('launcher down')
    })

    await expect(
      openCheckpoint(rig.ctx, WS_ID, GRAPH_STAGE, {
        memberKey: MEMBER_API,
        base: 'a',
        head: 'b',
        covers: ['T1']
      })
    ).rejects.toThrow('launcher down')

    expect(graphOf(h).checkpoints).toEqual([])
    expect(recordOf(h, 'T2').heldBy).toEqual([])
  })
})

describe('a blocked checkpoint', () => {
  it('keeps its holds while unrelated tasks keep dispatching', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T2'), task('T4', { dependsOn: ['T2'] }), task('U')])
    await patchGraph(h, (graph) => {
      graph.greenByMember[MEMBER_API] = 'g2'
      graph.integrationHeadByMember[MEMBER_API] = 'g2'
      patchRecord(graph, 'T2', { status: 'merged', mergeCommit: 'm2' })
      patchRecord(graph, 'T4', {
        status: 'accepted',
        attempt: 1,
        base: 'g2',
        worktreePath: '/wt/T4-a1',
        branch: 'quirky/T4-a1',
        sessionId: 'sess_T4-a1',
        heldBy: ['cp1']
      })
      graph.checkpoints.push({
        id: 'cp1',
        base: 'g0',
        head: 'g2',
        covers: ['T2'],
        holds: ['T4'],
        status: 'reviewing',
        round: {
          round: 1,
          mode: 'full',
          rangeBase: 'g0',
          rangeHead: 'g2',
          lenses: {
            correctness: { sessionId: 'lens_c', status: 'blocked', relaunches: 0, report: null },
            safety: { sessionId: 'lens_s', status: 'reported', relaunches: 0, report: null }
          },
          rulingsComplete: false,
          fixPackets: []
        }
      })
    })

    await rig.pass()

    expect(graphOf(h).checkpoints[0]?.status).toBe('blocked')
    expect(statusOf(h, 'T4')).toBe('accepted')
    expect(recordOf(h, 'T4').heldBy).toEqual(['cp1'])
    expect(rig.worker.merged).toEqual([])
    expect(rig.worker.dispatchedIds()).toEqual(['U#1'])
  })
})

describe('advancing an open checkpoint', () => {
  async function seedAcceptedFinding(rig: Rig, packetStatus: TaskRunRecord['status']) {
    await rig.submit([task('T1'), task('T2', { dependsOn: ['T1'] })])
    await patchGraph(h, (graph) => {
      patchRecord(graph, 'T1', { status: 'merged', mergeCommit: 'm1' })
    })
    await openCheckpoint(rig.ctx, WS_ID, GRAPH_STAGE, {
      memberKey: MEMBER_API,
      base: 'a',
      head: 'b',
      covers: ['T1']
    })
    await reportCheckpointLens(h, 'cp1', 'correctness', [makeFinding('C1', 'correctness')])
    await reportCheckpointLens(h, 'cp1', 'safety')
    await submitRulings(
      rig.ctx,
      undefined,
      {
        checkpointId: 'cp1',
        rulings: [
          {
            findingId: 'C1',
            decision: 'accept',
            effectiveSeverity: null,
            reason: 'ruled',
            by: 'orchestrator',
            at: 'T'
          }
        ]
      },
      ORCH_CALLER
    )
    await patchGraph(h, (graph) => {
      graph.checkpoints[0]?.round?.fixPackets.push({
        id: 'P1',
        findingIds: ['C1'],
        scopeFiles: ['src/fix.ts'],
        acceptance: ['test-fix'],
        brief: 'Fix C1',
        memberKey: MEMBER_API,
        record: { ...newTaskRecord(), status: packetStatus }
      })
    })
  }

  it('stays blocked with its holds when the only packet for an accepted finding stopped, and closes once a packet merges', async () => {
    const rig = await createRig(h)
    await seedAcceptedFinding(rig, 'stopped')

    await rig.pass()

    expect(graphOf(h).checkpoints[0]?.status).toBe('blocked')
    expect(recordOf(h, 'T2').heldBy).toEqual(['cp1'])
    expect(signalKinds(h)).toContain('stage-task-stopped')
    expect(signalKinds(h)).not.toContain('stage-checkpoint-closed')

    await patchGraph(h, (graph) => {
      const packet = graph.checkpoints[0]?.round?.fixPackets[0]
      if (packet) {
        packet.record = { ...packet.record, status: 'merged', mergeCommit: 'm_fix' }
      }
    })
    await rig.pass()

    expect(graphOf(h).checkpoints[0]?.status).toBe('closed')
    expect(recordOf(h, 'T2').heldBy).toEqual([])
  })

  it('starts the lens round of a checkpoint stored without one, once', async () => {
    const rig = await createRig(h)
    await rig.submit([task('T1'), task('T2', { dependsOn: ['T1'] })])
    await patchGraph(h, (graph) => {
      patchRecord(graph, 'T1', { status: 'merged', mergeCommit: 'm1' })
      patchRecord(graph, 'T2', { heldBy: ['cp1'] })
      graph.checkpoints.push({
        id: 'cp1',
        base: 'a',
        head: 'b',
        covers: ['T1'],
        holds: ['T2'],
        status: 'open',
        round: null
      })
    })

    await rig.pass()
    await rig.pass()

    const checkpoint = graphOf(h).checkpoints[0]
    expect(checkpoint?.status).toBe('reviewing')
    expect(Object.keys(checkpoint?.round?.lenses ?? {})).toEqual(['correctness', 'safety'])
    expect(h.launchedWorkers.filter((worker) => worker.role === 'check')).toHaveLength(2)
  })
})
