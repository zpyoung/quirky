import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GateRecord } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineLibraryEntry,
  PipelineStage
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import { makeFinding, reportFor, seedRun, startRound } from './lens-round-test-fixtures'
import {
  createHarness,
  makeStage,
  MEMBER_API,
  MEMBER_FOLDER,
  ORCH_CALLER,
  USER_CALLER
} from './pipeline-test-harness'
import type { ReviewStageDeps } from './review-stage-ops'
import {
  CHECKPOINT_LENSES,
  createFakeEngine,
  createFakeWorker,
  graphConfig,
  graphOf,
  GRAPH_STAGE,
  seedGraphRun,
  statusOf,
  task,
  WS_ID,
  type Harness
} from './task-graph-test-fixtures'

const AT = '2026-12-11T00:00:00.000Z'

let h: Harness

beforeEach(() => {
  h = createHarness({ liaisonEnabled: false })
})

afterEach(() => h.cleanup())

function entryOf(stages: PipelineStage[]): PipelineLibraryEntry {
  return {
    id: 'sdd',
    filePath: '/tmp/sdd.yaml',
    rawYaml: '',
    valid: true,
    definition: { id: 'sdd', name: 'SDD', description: '', defaultFor: [], stages },
    issues: [],
    updatedAt: AT
  }
}

function graphStage(): PipelineStage {
  return makeStage({
    id: GRAPH_STAGE,
    name: 'Graph',
    kind: 'task-graph',
    prompt: 'Plan and build the feature as a task graph.',
    taskGraph: graphConfig()
  })
}

function reviewStage(): PipelineStage {
  return makeStage({
    id: 'review',
    name: 'Review',
    kind: 'review',
    review: {
      lenses: CHECKPOINT_LENSES,
      threshold: 'LOW',
      roundCap: 5,
      closureRounds: true,
      entryGate: { command: 'pnpm test', ci: null, timeoutSeconds: 600 },
      fixers: { cast: null, width: 4 }
    }
  })
}

function gateRecord(overrides: Partial<GateRecord> = {}): GateRecord {
  return {
    id: 'gate_1',
    kind: 'entry',
    memberKey: MEMBER_API,
    base: 'base_sha',
    head: 'head_api_1',
    commands: ['pnpm test'],
    result: 'passed',
    via: 'local',
    ciRunUrl: null,
    failedCommand: null,
    outputTail: null,
    at: AT,
    ...overrides
  }
}

function memberOn(workspaceKey: Member['workspaceKey'], hostId: string): Member {
  return {
    hostId,
    workspaceKey,
    ownership: 'owned',
    repoIdentity: null,
    branch: null,
    addedAt: AT,
    addedBy: 'orchestrator'
  }
}

/** Review-stage ports that pass the entry gate and record the rounds the stage starts. */
function reviewSeams(gateResult: GateRecord['result'] = 'passed', dirty?: boolean) {
  const started: Parameters<ReviewStageDeps['startLensRound']>[1][] = []
  const gateRuns: string[] = []
  const seams: ReviewStageDeps = {
    runGateCommands: async (input) => {
      gateRuns.push(input.memberKey)
      return {
        record: gateRecord({ kind: input.kind, head: input.head, result: gateResult }),
        cacheUpdates: {}
      }
    },
    cleanTreeHash: async () => (dirty ? null : 'tree_clean'),
    readMergeBase: async () => 'merge_base_sha',
    startLensRound: async (_ctx, input) => {
      started.push(input)
      return {
        round: input.round,
        mode: input.mode,
        rangeBase: input.rangeBase,
        rangeHead: input.rangeHead,
        lenses: {},
        rulingsComplete: false,
        fixPackets: []
      }
    }
  }
  return { seams, started, gateRuns }
}

async function graphRig(options: Parameters<typeof seedGraphRun>[1] = {}) {
  await seedGraphRun(h, options)
  h.gitDirty.set(h.apiDir, false)
  const worker = createFakeWorker(h)
  const engine = createFakeEngine()
  h.setStageKindSeams({ scopedWorker: worker.worker, taskGraphEngine: engine.engine })
  return { worker, engine }
}

function orchestratorSignals() {
  return h.signals.filter((entry) => entry.target === 'orchestrator').map((entry) => entry.signal)
}

function stalledDecisions() {
  return (h.getWorkstream().decisions ?? []).filter(
    (decision) => decision.stage?.kind === 'stage-stalled' && decision.state !== 'settled'
  )
}

describe('opening stages by kind', () => {
  it('opens a task-graph stage normally and tells the orchestrator its instructions', async () => {
    h.library.sdd = entryOf([graphStage()])

    await h.pipelines.apply(WS_ID, { pipelineId: 'sdd' }, USER_CALLER)

    const state = h.getWorkstream().pipelineRun?.stages[GRAPH_STAGE]
    expect(state?.status).toBe('open')
    expect(state?.taskGraph ?? null).toBeNull()
    const opened = orchestratorSignals().find((signal) => signal.kind === 'stage-opened')
    expect(opened?.summary).toContain('Plan and build the feature as a task graph.')
    expect(opened?.summary).toContain('tasks submit')
  })

  it('opens a standard stage with the plain stage-opened note', async () => {
    await h.pipelines.apply(WS_ID, { pipelineId: 'bug-fix' }, USER_CALLER)

    const opened = orchestratorSignals().find((signal) => signal.kind === 'stage-opened')
    expect(opened?.summary).toBe('Opened stage Reproduce')
  })

  it('opens a review stage through its own engine: entry gate, then round 1 over the merge-base range', async () => {
    h.library.sdd = entryOf([reviewStage()])
    const review = reviewSeams()
    h.setStageKindSeams({ review: review.seams })

    await h.pipelines.apply(WS_ID, { pipelineId: 'sdd' }, USER_CALLER)

    const state = h.getWorkstream().pipelineRun?.stages['review']
    expect(state?.status).toBe('open')
    expect(state?.review?.entryGate?.result).toBe('passed')
    expect(review.gateRuns).toEqual([MEMBER_API])
    expect(review.started).toHaveLength(1)
    expect(review.started[0]).toMatchObject({
      round: 1,
      mode: 'full',
      rangeBase: 'merge_base_sha',
      rangeHead: 'head_api_1',
      owner: 'review'
    })
    expect(orchestratorSignals().map((signal) => signal.kind)).toContain('stage-opened')
  })

  const degradedCases: [string, Member[], string[]][] = [
    ['folder', [memberOn(MEMBER_FOLDER, 'local')], ['folder']],
    ['remote', [memberOn(MEMBER_API, 'host-b')], ['remote-host-unsupported']]
  ]

  it.each(degradedCases)(
    'degrades the review entry to an approval when every member is %s',
    async (_label, members, degradedFrom) => {
      h.cleanup()
      h = createHarness({ members })
      h.library.sdd = entryOf([reviewStage()])
      const review = reviewSeams()
      h.setStageKindSeams({ review: review.seams })

      await h.pipelines.apply(WS_ID, { pipelineId: 'sdd' }, USER_CALLER)

      const workstream = h.getWorkstream()
      const approvals = (workstream.decisions ?? []).filter(
        (decision) => decision.stage?.kind === 'stage-approval'
      )
      expect(approvals).toHaveLength(1)
      expect(approvals[0]?.stage?.degradedFrom).toEqual(degradedFrom)
      expect(workstream.pipelineRun?.stages['review']?.status).toBe('waiting-on-you')
      expect(review.started).toHaveLength(0)

      const again = await h.pipelines.requestAdvance(WS_ID, {}, ORCH_CALLER)
      expect(again.outcome).toBe('needs-decision')
      expect((h.getWorkstream().decisions ?? []).length).toBe(workstream.decisions?.length)
    }
  )
})

describe('requestAdvance on the new stage kinds', () => {
  it('refuses a task-graph stage with task_graph_incomplete', async () => {
    await seedGraphRun(h)

    const result = await h.pipelines.requestAdvance(WS_ID, {}, ORCH_CALLER)

    expect(result.outcome).toBe('gate-failed')
    if (result.outcome === 'gate-failed') {
      expect(result.gateResults.at(0)?.summary).toContain('task_graph_incomplete')
    }
    expect(h.getWorkstream().pipelineRun?.stages[GRAPH_STAGE]?.status).toBe('open')
  })

  it('refuses a review stage with review_not_clean while its round is unsettled', async () => {
    await seedRun(h)
    await startRound(h)

    const result = await h.pipelines.requestAdvance(WS_ID, {}, ORCH_CALLER)

    expect(result.outcome).toBe('gate-failed')
    if (result.outcome === 'gate-failed') {
      expect(result.gateResults.at(0)?.summary).toContain('review_not_clean')
    }
  })
})

describe('task-graph passes', () => {
  it('runs a pass after the graph is submitted', async () => {
    const rig = await graphRig()

    await h.pipelines.submitTaskGraph(undefined, { tasks: [task('A')] }, ORCH_CALLER)
    await h.pipelines.settleStageWork()

    expect(rig.worker.dispatchedIds()).toEqual(['A#1'])
    expect(statusOf(h, 'A')).toBe('running')
  })

  it('holds a review stage with no gate or round while a changed member is dirty', async () => {
    h.library.sdd = entryOf([reviewStage()])
    const review = reviewSeams('passed', true)
    h.setStageKindSeams({ review: review.seams })

    await h.pipelines.apply(WS_ID, { pipelineId: 'sdd' }, USER_CALLER)

    expect(review.gateRuns).toEqual([])
    expect(review.started).toEqual([])
    expect(h.getWorkstream().pipelineRun?.stages['review']?.review?.entryGate ?? null).toBeNull()
    expect(orchestratorSignals().map((signal) => signal.kind)).toContain('stage-gate-failed')
  })

  it('audits and merges a worker whose session went idle while still alive', async () => {
    await graphRig()
    await h.pipelines.submitTaskGraph(undefined, { tasks: [task('A')] }, ORCH_CALLER)
    await h.pipelines.settleStageWork()

    h.pipelines.onScopedWorkerReturned(WS_ID, GRAPH_STAGE, 'sess_A-a1')
    await h.pipelines.settleStageWork()

    expect(statusOf(h, 'A')).toBe('merged')
    expect(h.getWorkstream().pipelineRun?.stages[GRAPH_STAGE]?.status).toBe('passed')
  })

  it('dispatches nothing until the graph is approved, then runs a pass on approval', async () => {
    const rig = await graphRig({ config: { requireGraphApproval: true } })
    await h.pipelines.submitTaskGraph(undefined, { tasks: [task('A')] }, ORCH_CALLER)
    await h.pipelines.settleStageWork()
    expect(rig.worker.dispatchedIds()).toEqual([])

    const approval = (h.getWorkstream().decisions ?? []).find(
      (decision) => decision.stage?.kind === 'graph-approval'
    )
    await h.decisions.answer(
      { id: WS_ID, decisionId: approval?.id ?? '', optionId: 'approve' },
      { agentSessionId: null }
    )
    await h.pipelines.settleStageWork()

    expect(graphOf(h).approval).toBe('approved')
    expect(rig.worker.dispatchedIds()).toEqual(['A#1'])
  })

  it('drops the stopped task and its dependents when a stalled stage is settled with drop', async () => {
    const rig = await graphRig()
    await h.pipelines.submitTaskGraph(
      undefined,
      { tasks: [task('X'), task('Y', { dependsOn: ['X'] }), task('Z')] },
      ORCH_CALLER
    )
    await h.pipelines.settleStageWork()
    rig.worker.script('X', { outcome: 'head-moved' })
    rig.worker.finish('X')
    rig.worker.finish('Z')

    h.pipelines.onScopedWorkerReturned(WS_ID, GRAPH_STAGE, 'sess_X-a1')
    await h.pipelines.settleStageWork()
    h.pipelines.onScopedWorkerReturned(WS_ID, GRAPH_STAGE, 'sess_Z-a1')
    await h.pipelines.settleStageWork()

    const stalled = stalledDecisions()
    expect(stalled).toHaveLength(1)
    await h.decisions.answer(
      { id: WS_ID, decisionId: stalled[0]?.id ?? '', optionId: 'drop' },
      { agentSessionId: null }
    )
    await h.pipelines.settleStageWork()

    expect(statusOf(h, 'X')).toBe('dropped')
    expect(statusOf(h, 'Y')).toBe('dropped')
    expect(statusOf(h, 'Z')).toBe('merged')
  })
})

describe('review round evaluation', () => {
  async function reportedReviewRound(findingId: string | null) {
    await seedRun(h)
    await startRound(h)
    await reportFor(h, 'correctness', {
      findings: findingId ? [makeFinding(findingId, 'correctness')] : []
    })
    await reportFor(h, 'safety')
    await h.mutateWorkstream((draft) => {
      const review = draft.pipelineRun?.stages['review']?.review
      if (review) {
        review.entryGate = gateRecord()
      }
    })
  }

  it('passes the stage when rulings complete with nothing to fix and the gate is green', async () => {
    await reportedReviewRound(null)

    await h.pipelines.submitRulings(undefined, { rulings: [] }, ORCH_CALLER)
    await h.pipelines.settleStageWork()

    expect(h.getWorkstream().pipelineRun?.stages['review']?.status).toBe('passed')
  })

  it('waits for the orchestrator to packet an accepted finding before evaluating', async () => {
    await reportedReviewRound('C1')

    await h.pipelines.submitRulings(
      undefined,
      {
        rulings: [
          {
            findingId: 'C1',
            decision: 'accept',
            effectiveSeverity: null,
            reason: 'real bug',
            by: 'orchestrator',
            at: AT
          }
        ]
      },
      ORCH_CALLER
    )
    await h.pipelines.settleStageWork()

    expect(h.getWorkstream().pipelineRun?.stages['review']?.status).toBe('open')
    expect(
      (h.getWorkstream().activity ?? []).some((entry) => entry.kind === 'stage-review-round-closed')
    ).toBe(false)
  })
})

describe('restart', () => {
  it('turns a gate that was running into a check-error and runs a pass for the task-graph stage', async () => {
    const rig = await graphRig()
    await h.pipelines.submitTaskGraph(undefined, { tasks: [task('A')] }, ORCH_CALLER)
    await h.pipelines.settleStageWork()
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun?.stages[GRAPH_STAGE]?.taskGraph?.gates.push(
        gateRecord({ kind: 'merge', result: 'running' })
      )
    })
    rig.worker.finish('A')

    await h.pipelines.start()
    await h.pipelines.settleStageWork()

    const interrupted = graphOf(h).gates.find((gate) => gate.id === 'gate_1')
    expect(interrupted?.result).toBe('check-error')
    expect(interrupted?.outputTail).toContain('interrupted-by-restart')
    expect(statusOf(h, 'A')).toBe('merged')
  })

  it('re-runs the entry gate of a review stage that has no round yet', async () => {
    await seedRun(h)
    await h.mutateWorkstream((draft) => {
      const run = draft.pipelineRun
      const review = run?.stages['review']?.review
      if (run && review) {
        // the seeded stage has no entry command, which would pass from the cache without a run
        run.definition.stages = [reviewStage()]
        review.entryGate = gateRecord({ result: 'running' })
      }
    })
    const review = reviewSeams()
    h.setStageKindSeams({ review: review.seams })

    await h.pipelines.start()
    await h.pipelines.settleStageWork()

    const state = h.getWorkstream().pipelineRun?.stages['review']
    expect(review.gateRuns).toEqual([MEMBER_API])
    expect(state?.review?.entryGate?.result).toBe('passed')
    expect(review.started).toHaveLength(1)
  })
})

describe('mixed versions', () => {
  it('refuses to apply or switch to a pipeline with new stage kinds on a host without the capability', async () => {
    h.cleanup()
    h = createHarness({ hostSupportsStageKinds: () => false })
    h.library.sdd = entryOf([graphStage(), reviewStage()])
    await h.mutateWorkstream((draft) => {
      draft.ownerHostId = 'runtime:old-host'
    })

    await expect(
      h.pipelines.apply(WS_ID, { pipelineId: 'sdd' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'stage_kind_unsupported' })
    await expect(
      h.pipelines.switchPipeline(
        WS_ID,
        { pipelineId: 'sdd', startStageId: GRAPH_STAGE },
        USER_CALLER
      )
    ).rejects.toMatchObject({ reason: 'stage_kind_unsupported' })
    expect(h.getWorkstream().pipelineRun).toBeUndefined()
  })

  it('lets a host with the capability, and the local host, run the new stage kinds', async () => {
    h.cleanup()
    h = createHarness({ hostSupportsStageKinds: () => true })
    h.library.sdd = entryOf([graphStage()])
    await h.mutateWorkstream((draft) => {
      draft.ownerHostId = 'runtime:new-host'
    })

    const applied = await h.pipelines.apply(WS_ID, { pipelineId: 'sdd' }, USER_CALLER)

    expect(applied.pipelineRun?.currentStageId).toBe(GRAPH_STAGE)
  })
})
