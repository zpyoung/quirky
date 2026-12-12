import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FixPacketRecord,
  GateRecord,
  LensRoundLensState,
  LensRoundRecord,
  ReviewRunState,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import {
  LENSES,
  makeReport,
  NOW,
  runningRecord,
  runtimeCtx,
  seedRun,
  signalKinds,
  type Harness
} from './lens-round-test-fixtures'
import { createHarness, MEMBER_API } from './pipeline-test-harness'
import { runReviewFixPass } from './review-stage-fix-batch'
import { REVIEW_STAGE_DEPS, type ReviewStageDeps } from './review-stage-ops'
import type { DispatchInput, EvaluateResult, MergeResult, ScopedWorker } from './scoped-worker'
import { runPassInBackground, settleStageKindWork } from './stage-kind-runtime'

const START = 'green1'
const WS = 'ws_1'
const STAGE = 'review'

let h: Harness
let rig: ReturnType<typeof createRig>

beforeEach(() => {
  h = createHarness()
  rig = createRig()
})

afterEach(() => {
  vi.restoreAllMocks()
  h.cleanup()
})

function acceptedResult(record: TaskRunRecord): EvaluateResult {
  const commit = `commit_${record.sessionId}`
  return {
    outcome: 'accepted',
    treeHash: 'tree',
    commit,
    record: { ...record, status: 'accepted', treeHash: 'tree', commit },
    cacheUpdates: {}
  }
}

function acceptanceFailure(command = 'pnpm test'): EvaluateResult {
  return { outcome: 'acceptance-failed', command, outputTail: 'boom', cacheUpdates: {} }
}

function createRig() {
  const dispatched: DispatchInput[] = []
  const merges: string[] = []
  const evaluations = new Map<string, EvaluateResult[]>()
  const mergeResults = new Map<string, MergeResult>()
  const gateRuns: string[][] = []
  const gateResults: GateRecord['result'][] = []
  let mergeSeq = 0
  let gateHold: Promise<void> = Promise.resolve()
  h.gitDirty.set(h.apiDir, false)

  const worker: ScopedWorker = {
    dispatch: async (input) => {
      dispatched.push(input)
      const sessionId = `retry_${input.taskId}_a${input.attempt}`
      h.aliveSessions.add(sessionId)
      return {
        ...runningRecord(input.taskId),
        attempt: input.attempt,
        base: input.base,
        sessionId,
        worktreePath: input.record?.worktreePath ?? null,
        branch: input.record?.branch ?? null
      }
    },
    evaluateReturn: async (record) =>
      evaluations.get(record.sessionId ?? '')?.shift() ?? acceptedResult(record),
    merge: async (record) => {
      const branch = record.branch ?? ''
      merges.push(branch)
      const scripted = mergeResults.get(branch)
      if (scripted) {
        return scripted
      }
      mergeSeq += 1
      const mergeCommit = `merge_${mergeSeq}`
      h.gitHeads.set(h.apiDir, mergeCommit)
      return { mergeCommit, record: { ...record, status: 'merged', mergeCommit } }
    },
    discard: async () => undefined
  }

  const runGateCommands: ReviewStageDeps['runGateCommands'] = async (input) => {
    gateRuns.push(input.commands)
    await gateHold
    const result = gateResults.shift() ?? 'passed'
    return {
      record: {
        id: 'fake',
        kind: input.kind,
        memberKey: input.memberKey,
        base: input.base,
        head: input.head,
        commands: input.commands,
        result,
        via: 'local',
        ciRunUrl: null,
        failedCommand: result === 'failed' ? (input.commands.at(0) ?? null) : null,
        outputTail: null,
        at: NOW
      },
      cacheUpdates: {}
    }
  }

  h.setStageKindSeams({
    scopedWorker: worker,
    retryDelayMs: 0,
    review: { ...REVIEW_STAGE_DEPS, runGateCommands, readMergeBase: async () => 'merge_base_1' }
  })

  return {
    worker,
    dispatched,
    merges,
    holdGates: () => {
      let release = () => {}
      gateHold = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    },
    gateRuns,
    script: (sessionId: string, ...results: EvaluateResult[]) => {
      evaluations.set(sessionId, results)
    },
    scriptMerge: (branch: string, result: MergeResult | null) => {
      if (result) {
        mergeResults.set(branch, result)
      } else {
        mergeResults.delete(branch)
      }
    },
    queueGate: (...next: GateRecord['result'][]) => {
      gateResults.push(...next)
    },
    pass: async () => {
      await runReviewFixPass(runtimeCtx(h), WS, STAGE, worker, {
        commitsBetween: async () => []
      })
      await settleStageKindWork(runtimeCtx(h))
    }
  }
}

function packet(id: string, overrides: Partial<TaskRunRecord> = {}): FixPacketRecord {
  return {
    id,
    findingIds: [`F_${id}`],
    scopeFiles: [`src/${id}.ts`],
    acceptance: [`test-${id}`],
    brief: `fix ${id}`,
    memberKey: MEMBER_API,
    record: { ...runningRecord(id), ...overrides }
  }
}

function roundRecord(fixPackets: FixPacketRecord[]): LensRoundRecord {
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

async function seed(packets: FixPacketRecord[]): Promise<void> {
  await seedRun(h)
  h.gitHeads.set(h.apiDir, 'head_api_2')
  await h.mutateWorkstream((draft) => {
    const review = draft.pipelineRun?.stages[STAGE]?.review
    if (!review) {
      return
    }
    review.rounds = [roundRecord(packets)]
    review.stageStartByMember = { [MEMBER_API]: START }
    review.entryGate = {
      id: 'entry_1',
      kind: 'entry',
      memberKey: MEMBER_API,
      base: START,
      head: START,
      commands: [],
      result: 'passed',
      via: 'local',
      ciRunUrl: null,
      failedCommand: null,
      outputTail: null,
      at: NOW
    }
  })
}

function reviewOf(): ReviewRunState {
  const review = h.getWorkstream().pipelineRun?.stages[STAGE]?.review
  if (!review) {
    throw new Error('the stage has no review state')
  }
  return review
}

function packetOf(id: string): FixPacketRecord {
  const found = reviewOf()
    .rounds.at(0)
    ?.fixPackets.find((candidate) => candidate.id === id)
  if (!found) {
    throw new Error(`no packet ${id}`)
  }
  return found
}

describe('merge and gate', () => {
  it('merges an accepted packet, gates it green and wakes the round evaluation', async () => {
    await seed([packet('p1')])

    await rig.pass()

    expect(packetOf('p1').record).toMatchObject({ status: 'merged', mergeCommit: 'merge_1' })
    expect(reviewOf().integrationHeadByMember[MEMBER_API]).toBe('merge_1')
    expect(reviewOf().greenByMember[MEMBER_API]).toBe('merge_1')
    expect(reviewOf().gates.at(-1)).toMatchObject({
      kind: 'fix-batch',
      result: 'passed',
      base: START,
      head: 'merge_1'
    })
    expect(rig.gateRuns).toEqual([['test-p1']])
    expect(h.launchedWorkers).toHaveLength(2)
  })

  it('holds green and wakes the orchestrator when the fix-batch gate is red', async () => {
    await seed([packet('p1')])
    rig.queueGate('failed')

    await rig.pass()

    expect(reviewOf().greenByMember[MEMBER_API]).toBe(START)
    expect(reviewOf().integrationHeadByMember[MEMBER_API]).toBe('merge_1')
    expect(reviewOf().gates.at(-1)).toMatchObject({ kind: 'fix-batch', result: 'failed' })
    expect(signalKinds(h)).toContain('stage-gate-failed')
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('does not rerun a red gate for the same head', async () => {
    await seed([packet('p1')])
    rig.queueGate('failed')
    await rig.pass()

    await rig.pass()

    expect(rig.gateRuns).toHaveLength(1)
  })

  it('stops merging and wakes the orchestrator when the main tree moved', async () => {
    await seed([packet('p1'), packet('p2')])
    rig.scriptMerge('quirky/ws/p1', { error: 'main-tree-moved' })

    await rig.pass()

    expect(rig.merges).toEqual(['quirky/ws/p1'])
    expect(packetOf('p1').record.status).toBe('accepted')
    expect(packetOf('p2').record.status).toBe('accepted')
    expect(rig.gateRuns).toHaveLength(0)
    expect(signalKinds(h)).toContain('stage-main-tree-paused')
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('leaves a packet for the next pass when its member is busy', async () => {
    await seed([packet('p1')])
    rig.scriptMerge('quirky/ws/p1', { error: 'member-busy' })

    await rig.pass()

    expect(packetOf('p1').record.status).toBe('accepted')
    expect(signalKinds(h)).not.toContain('stage-task-stopped')

    rig.scriptMerge('quirky/ws/p1', null)
    await rig.pass()

    expect(packetOf('p1').record.status).toBe('merged')
  })

  it('stops a packet whose branch moved and wakes the orchestrator', async () => {
    await seed([packet('p1')])
    rig.scriptMerge('quirky/ws/p1', { error: 'branch-moved' })

    await rig.pass()

    expect(packetOf('p1').record.status).toBe('stopped')
    expect(signalKinds(h)).toContain('stage-task-stopped')
  })
})

describe('batch gate', () => {
  it('merges every accepted packet of a member in one pass and gates them once', async () => {
    await seed([packet('p1'), packet('p2')])

    await rig.pass()

    expect(rig.merges).toEqual(['quirky/ws/p1', 'quirky/ws/p2'])
    expect(rig.gateRuns).toEqual([['test-p1', 'test-p2']])
    expect(reviewOf().greenByMember[MEMBER_API]).toBe('merge_2')
  })

  it('does not gate or advance green when the member HEAD moved after the merge', async () => {
    await seed([packet('p1')])
    const moved: MergeResult = {
      mergeCommit: 'merge_x',
      record: { ...packet('p1').record, status: 'merged', mergeCommit: 'merge_x' }
    }
    rig.scriptMerge('quirky/ws/p1', moved)

    await rig.pass()

    expect(rig.gateRuns).toHaveLength(0)
    expect(reviewOf().greenByMember[MEMBER_API]).toBe(START)
    expect(signalKinds(h)).toContain('stage-main-tree-paused')
  })

  it('audits a session id passed to a call that arrives mid-pass in the rerun', async () => {
    await seed([packet('p1'), packet('p2')])
    h.aliveSessions.add('fix_p2')
    const release = rig.holdGates()

    const first = rig.pass()
    await vi.waitFor(() => expect(rig.gateRuns).toHaveLength(1))
    const second = runReviewFixPass(runtimeCtx(h), WS, STAGE, rig.worker, {
      returnedSessionIds: new Set(['fix_p2']),
      commitsBetween: async () => []
    })
    release()
    await Promise.all([first, second])

    expect(packetOf('p2').record.status).toBe('merged')
  })
})

describe('audit', () => {
  it('retries a failed acceptance once in a fresh session with the failure in the brief', async () => {
    await seed([packet('p1')])
    rig.script('fix_p1', acceptanceFailure('pnpm test'))

    await rig.pass()

    expect(rig.dispatched).toHaveLength(1)
    expect(rig.dispatched.at(0)).toMatchObject({ kind: 'fix', attempt: 2, base: 'green1' })
    expect(rig.dispatched.at(0)?.contract).toContain('Failed command: pnpm test')
    expect(packetOf('p1').record).toMatchObject({
      status: 'running',
      attempt: 2,
      sessionId: 'retry_review-r1-p1_a2'
    })
    const sessions = h.getWorkstream().pipelineRun?.stages[STAGE]?.sessions ?? []
    expect(sessions.map((binding) => binding.sessionId)).toContain('retry_review-r1-p1_a2')
    expect(signalKinds(h)).not.toContain('stage-task-stopped')

    h.aliveSessions.delete('retry_review-r1-p1_a2')
    await rig.pass()

    expect(packetOf('p1').record.status).toBe('merged')
  })

  it('stops a packet whose second attempt fails acceptance', async () => {
    await seed([packet('p1', { attempt: 2 })])
    rig.script('fix_p1', acceptanceFailure('pnpm test'))

    await rig.pass()

    expect(rig.dispatched).toHaveLength(0)
    expect(packetOf('p1').record).toMatchObject({
      status: 'stopped',
      stopReason: 'acceptance failed: pnpm test'
    })
    expect(signalKinds(h)).toContain('stage-task-stopped')
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('stops a packet that changed files outside its scope and wakes the orchestrator', async () => {
    await seed([packet('p1')])
    rig.script('fix_p1', { outcome: 'scope-violation', outside: ['src/z.ts'] })

    await rig.pass()

    expect(packetOf('p1').record.status).toBe('stopped')
    expect(packetOf('p1').record.stopReason).toContain('src/z.ts')
    expect(signalKinds(h)).toContain('stage-task-stopped')
    expect(rig.merges).toHaveLength(0)
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('does not audit a packet whose session is still alive', async () => {
    await seed([packet('p1')])
    h.aliveSessions.add('fix_p1')

    await rig.pass()

    expect(packetOf('p1').record.status).toBe('running')
    expect(rig.merges).toHaveLength(0)
  })
})

describe('seeding', () => {
  it('seeds green and the integration head from the stage start on first touch', async () => {
    await seed([packet('p1')])
    h.aliveSessions.add('fix_p1')

    await rig.pass()

    expect(reviewOf().greenByMember[MEMBER_API]).toBe(START)
    expect(reviewOf().integrationHeadByMember[MEMBER_API]).toBe(START)
  })
})

describe('background pass retry', () => {
  it('retries a failed pass once and stays quiet when the retry passes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await seed([])
    const work = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('disk busy'))
    work.mockResolvedValue(undefined)

    runPassInBackground(runtimeCtx(h), 'test pass', WS, STAGE, work)
    await settleStageKindWork(runtimeCtx(h))

    expect(work).toHaveBeenCalledTimes(2)
    expect(signalKinds(h)).not.toContain('stage-gate-failed')
  })

  it('wakes the orchestrator when the retry fails too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await seed([])
    const work = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('disk busy'))

    runPassInBackground(runtimeCtx(h), 'test pass', WS, STAGE, work)
    await settleStageKindWork(runtimeCtx(h))

    expect(work).toHaveBeenCalledTimes(2)
    const woke = h.signals.find((entry) => entry.signal.kind === 'stage-gate-failed')
    expect(woke?.signal.summary).toContain('test pass failed twice: disk busy')
  })
})
