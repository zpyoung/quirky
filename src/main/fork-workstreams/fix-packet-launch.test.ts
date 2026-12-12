import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  FixPacketRecord,
  GateRecord,
  LensRoundLensState,
  LensRoundRecord,
  ReviewRunState,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { launchPendingFixPackets } from './fix-packet-launch'
import {
  LENSES,
  makeReport,
  runningRecord,
  runtimeCtx,
  seedRun,
  signalKinds,
  type Harness
} from './lens-round-test-fixtures'
import { createHarness, MEMBER_API } from './pipeline-test-harness'
import { runReviewFixPass } from './review-stage-fix-batch'
import { REVIEW_STAGE_DEPS, type ReviewStageDeps } from './review-stage-ops'
import type { ScopedWorker } from './scoped-worker'
import { isScopedWorkerSession } from './stage-kind-sessions'
import { settleStageKindWork } from './stage-kind-runtime'
import { resolveEngine, resolveMemberTargets } from './task-graph-engine'
import { dispatchStep } from './task-graph-dispatch'
import { createFakeWorker } from './task-graph-test-fixtures'

const WS = 'ws_1'
const STAGE = 'review'
const START = 'green1'

let h: Harness
let fake: ReturnType<typeof createFakeWorker>
let worker: ScopedWorker
let gateRuns: string[][]

beforeEach(() => {
  h = createHarness()
  fake = createFakeWorker(h)
  gateRuns = []
  h.gitDirty.set(h.apiDir, false)
  worker = {
    ...fake.worker,
    merge: async (record, target) => {
      const result = await fake.worker.merge(record, target)
      if ('mergeCommit' in result) {
        h.gitHeads.set(h.apiDir, result.mergeCommit)
      }
      return result
    }
  }
  const runGateCommands: ReviewStageDeps['runGateCommands'] = async (input) => {
    gateRuns.push(input.commands)
    const record: GateRecord = {
      id: 'fake',
      kind: input.kind,
      memberKey: input.memberKey,
      base: input.base,
      head: input.head,
      commands: input.commands,
      result: 'passed',
      via: 'local',
      ciRunUrl: null,
      failedCommand: null,
      outputTail: null,
      at: '2026-12-11T00:00:00.000Z'
    }
    return { record, cacheUpdates: {} }
  }
  h.setStageKindSeams({
    scopedWorker: worker,
    retryDelayMs: 0,
    review: { ...REVIEW_STAGE_DEPS, runGateCommands, readMergeBase: async () => 'merge_base_1' }
  })
})

afterEach(() => h.cleanup())

function pending(id: string, scopeFiles = [`src/${id}.ts`]): FixPacketRecord {
  const idle: TaskRunRecord = {
    ...runningRecord(id),
    status: 'pending',
    attempt: 0,
    base: null,
    headAtDispatch: null,
    worktreePath: null,
    branch: null,
    sessionId: null
  }
  return {
    id,
    findingIds: [`F_${id}`],
    scopeFiles,
    acceptance: [`test-${id}`],
    brief: `fix ${id}`,
    memberKey: MEMBER_API,
    record: idle
  }
}

function round(fixPackets: FixPacketRecord[]): LensRoundRecord {
  return {
    round: 1,
    mode: 'full',
    rangeBase: 'r0_head',
    rangeHead: 'r1_head',
    lenses: Object.fromEntries(
      LENSES.map((lens): [string, LensRoundLensState] => [
        lens.id,
        {
          sessionId: `s_${lens.id}`,
          status: 'reported',
          relaunches: 0,
          report: makeReport(lens.id, `s_${lens.id}`)
        }
      ])
    ),
    rulingsComplete: true,
    fixPackets
  }
}

async function seedReview(packets: FixPacketRecord[], width = 4): Promise<void> {
  await seedRun(h)
  await h.mutateWorkstream((draft) => {
    const run = draft.pipelineRun
    const review = run?.stages[STAGE]?.review
    const stage = run?.definition.stages.at(0)
    if (!review || !stage?.review) {
      return
    }
    stage.review.fixers.width = width
    review.rounds = [round(packets)]
    review.stageStartByMember = { [MEMBER_API]: START }
  })
}

function reviewOf(): ReviewRunState {
  const review = h.getWorkstream().pipelineRun?.stages[STAGE]?.review
  if (!review) {
    throw new Error('the stage has no review state')
  }
  return review
}

function recordOf(id: string): TaskRunRecord {
  const found = reviewOf()
    .rounds.at(0)
    ?.fixPackets.find((candidate) => candidate.id === id)
  if (!found) {
    throw new Error(`no packet ${id}`)
  }
  return found.record
}

function launch(): Promise<void> {
  return launchPendingFixPackets(runtimeCtx(h), WS, STAGE, worker)
}

async function reviewPass(): Promise<void> {
  await runReviewFixPass(runtimeCtx(h), WS, STAGE, worker, { commitsBetween: async () => [] })
  await settleStageKindWork(runtimeCtx(h))
}

describe('launchPendingFixPackets', () => {
  it('launches the second packet once the first is accepted and the pass runs at width 1', async () => {
    await seedReview([pending('p1'), pending('p2')], 1)

    await launch()

    expect(fake.dispatchedIds()).toEqual(['review-r1-p1#1'])
    expect(recordOf('p2').status).toBe('pending')
    const bound = h.getWorkstream().pipelineRun?.stages[STAGE]?.sessions.map((s) => s.sessionId)
    expect(bound).toContain('sess_review-r1-p1-a1')

    fake.finish('review-r1-p1')
    await reviewPass()

    expect(recordOf('p1').status).toBe('merged')
    expect(recordOf('p2')).toMatchObject({ status: 'running', sessionId: 'sess_review-r1-p2-a1' })
    expect(fake.dispatchedIds()).toEqual(['review-r1-p1#1', 'review-r1-p2#1'])
  })

  it('keeps a packet waiting while its scope overlaps a running packet', async () => {
    const running = { ...pending('p1', ['src/a.ts']), record: runningRecord('p1') }
    await seedReview([running, pending('p2', ['src/a.ts']), pending('p3', ['src/c.ts'])])
    h.aliveSessions.add('fix_p1')

    await launch()

    expect(fake.dispatchedIds()).toEqual(['review-r1-p3#1'])
    expect(recordOf('p2').status).toBe('pending')
    expect(recordOf('p3').status).toBe('running')
  })

  it('records a stopped packet with the reason when its dispatch fails', async () => {
    await seedReview([pending('p1'), pending('p2')])
    fake.failDispatchFor('review-r1-p1')

    await launch()

    expect(recordOf('p1')).toMatchObject({ status: 'stopped', stopReason: 'launcher down' })
    expect(recordOf('p2').status).toBe('running')
    expect(signalKinds(h)).toContain('stage-task-stopped')
  })

  it('stops a pending packet whose member no longer resolves, with a reason and a signal', async () => {
    await seedReview([pending('p1'), pending('p2')])
    h.unresolvableWorkspaces.add(MEMBER_API)

    await launch()

    expect(fake.dispatchedIds()).toEqual([])
    expect(recordOf('p1')).toMatchObject({ status: 'stopped' })
    expect(recordOf('p1').stopReason).toContain(MEMBER_API)
    expect(recordOf('p2').status).toBe('stopped')
    expect(signalKinds(h)).toContain('stage-task-stopped')
  })

  it('dispatches each pending checkpoint packet once when a task-graph pass and the launcher race', async () => {
    await seedRun(h, { kind: 'task-graph' })
    await h.mutateWorkstream((draft) => {
      const graph = draft.pipelineRun?.stages['graph']?.taskGraph
      const checkpoint = graph?.checkpoints.at(0)
      if (graph && checkpoint) {
        graph.greenByMember[MEMBER_API] = START
        checkpoint.round = round([pending('p1'), pending('p2')])
      }
    })
    const ctx = runtimeCtx(h)
    const run = h.getWorkstream().pipelineRun
    if (!run) {
      throw new Error('no pipeline run')
    }

    await Promise.all([
      dispatchStep({
        ctx,
        wsId: WS,
        stageId: 'graph',
        runId: run.id,
        worker,
        engine: resolveEngine(),
        targets: await resolveMemberTargets(ctx, h.getWorkstream()),
        returnedSessionIds: new Set()
      }),
      launchPendingFixPackets(ctx, WS, 'graph', worker)
    ])

    expect(fake.dispatchedIds().toSorted()).toEqual(['cp1-r1-p1#1', 'cp1-r1-p2#1'])
  })

  it('launches pending checkpoint packets of a task-graph stage', async () => {
    await seedRun(h, { kind: 'task-graph' })
    await h.mutateWorkstream((draft) => {
      const checkpoint = draft.pipelineRun?.stages['graph']?.taskGraph?.checkpoints.at(0)
      if (checkpoint) {
        checkpoint.round = round([pending('p1'), pending('p2')])
      }
    })

    await launchPendingFixPackets(runtimeCtx(h), WS, 'graph', worker)

    expect(fake.dispatchedIds()).toEqual(['cp1-r1-p1#1', 'cp1-r1-p2#1'])
  })

  it('lets a review round with every packet launched and merged reach its evaluation', async () => {
    await seedReview([pending('p1'), pending('p2')])
    await launch()
    fake.finish('review-r1-p1')
    fake.finish('review-r1-p2')

    await reviewPass()

    expect(recordOf('p1').status).toBe('merged')
    expect(recordOf('p2').status).toBe('merged')
    expect(gateRuns).toHaveLength(1)
    expect(h.launchedWorkers).toHaveLength(2)
  })
})

describe('isScopedWorkerSession', () => {
  it('recognises a review fix session', async () => {
    await seedReview([{ ...pending('p1'), record: runningRecord('p1') }])
    const run = h.getWorkstream().pipelineRun
    const stage = run?.definition.stages.at(0)
    const state = run?.stages[STAGE]
    if (!stage || !state) {
      throw new Error('no review stage')
    }

    expect(isScopedWorkerSession(stage, state, 'fix_p1')).toBe(true)
    expect(isScopedWorkerSession(stage, state, 'someone_else')).toBe(false)
  })
})
