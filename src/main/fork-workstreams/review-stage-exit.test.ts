import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  Finding,
  FixPacketRecord,
  GateRecord,
  LedgerEntry,
  LensRoundLensState,
  LensRoundRecord,
  Severity,
  TaskStatus
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import {
  LENSES,
  makeFinding,
  makeReport,
  NOW,
  runningRecord,
  runtimeCtx,
  seedRun,
  signalKinds,
  type Harness
} from './lens-round-test-fixtures'
import { createHarness, MEMBER_API, MEMBER_WEB } from './pipeline-test-harness'
import { evaluateReviewRound, isReviewClean } from './review-stage-exit'
import { REVIEW_STAGE_DEPS } from './review-stage-ops'

const STAGE_START = 'stage_start'
const NEXT_HEAD = 'head_api_2'
const MERGE_BASE = 'merge_base_1'

let h: Harness
let mergeBase: string | null

beforeEach(async () => {
  h = createHarness()
  mergeBase = MERGE_BASE
  await seedRun(h)
  h.gitHeads.set(h.apiDir, NEXT_HEAD)
})

afterEach(() => h.cleanup())

function gate(result: GateRecord['result']): GateRecord {
  return {
    id: 'gate_1',
    kind: 'entry',
    memberKey: MEMBER_API,
    base: STAGE_START,
    head: STAGE_START,
    commands: [],
    result,
    via: 'local',
    ciRunUrl: null,
    failedCommand: null,
    outputTail: null,
    at: NOW
  }
}

function roundRecord(
  n: number,
  findings: Finding[] = [],
  overrides: Partial<LensRoundRecord> = {}
): LensRoundRecord {
  return {
    round: n,
    mode: n === 1 ? 'full' : 'closure',
    rangeBase: `r${n - 1}_head`,
    rangeHead: `r${n}_head`,
    lenses: Object.fromEntries(
      LENSES.map((lens): [string, LensRoundLensState] => [
        lens.id,
        {
          sessionId: `s_${n}_${lens.id}`,
          status: 'reported',
          relaunches: 0,
          report: makeReport(
            lens.id,
            `s_${n}_${lens.id}`,
            lens.id === 'correctness' ? findings : []
          )
        }
      ])
    ),
    rulingsComplete: true,
    fixPackets: [],
    ...overrides
  }
}

function packet(
  id: string,
  findingIds: string[],
  status: TaskStatus,
  stopReason: string | null = null
): FixPacketRecord {
  return {
    id,
    findingIds,
    scopeFiles: ['src/a.ts'],
    acceptance: [],
    brief: 'fix it',
    memberKey: MEMBER_API,
    record: { ...runningRecord(id), status, stopReason }
  }
}

function entry(finding: Finding, overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    finding,
    ruling: {
      findingId: finding.id,
      decision: 'accept',
      effectiveSeverity: null,
      reason: 'real',
      by: 'orchestrator',
      at: NOW
    },
    stageId: 'review',
    origin: 'review',
    firstRound: 1,
    lastSeenRound: 1,
    seenInRounds: [1],
    vetoedAt: null,
    ...overrides
  }
}

type Seed = {
  rounds: LensRoundRecord[]
  ledger?: LedgerEntry[]
  gate?: GateRecord['result']
  threshold?: Severity
  roundCap?: number
  closureRounds?: boolean
  extraRounds?: number
}

async function seed(options: Seed): Promise<void> {
  await h.mutateWorkstream((draft) => {
    const run = draft.pipelineRun
    const state = run?.stages['review']
    const config = run?.definition.stages.at(0)?.review
    if (!state?.review || !config) {
      return
    }
    state.review.rounds = options.rounds
    state.review.stageStartByMember = { [MEMBER_API]: STAGE_START }
    state.review.entryGate = gate(options.gate ?? 'passed')
    state.extraRounds = options.extraRounds ?? 0
    config.threshold = options.threshold ?? 'LOW'
    config.roundCap = options.roundCap ?? 5
    config.closureRounds = options.closureRounds ?? true
    draft.rulingsLedger = options.ledger ?? []
  })
}

function evaluate(): Promise<void> {
  return evaluateReviewRound(runtimeCtx(h), 'ws_1', 'review', {
    ...REVIEW_STAGE_DEPS,
    readMergeBase: async () => mergeBase
  })
}

function reviewState() {
  return h.getWorkstream().pipelineRun?.stages['review']
}

function roundCapDecisions() {
  return (h.getWorkstream().decisions ?? []).filter((d) => d.stage?.kind === 'round-cap')
}

const HIGH_OPEN = makeFinding('C1', 'correctness', { severity: 'HIGH' })

describe('clean round', () => {
  it('passes the stage when nothing was dispatched, nothing open is above the threshold, and the gate is green', async () => {
    await seed({ rounds: [roundRecord(1)] })

    await evaluate()

    expect(reviewState()?.status).toBe('passed')
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('records the closed round as activity', async () => {
    await seed({ rounds: [roundRecord(1)] })

    await evaluate()

    expect(h.getWorkstream().activity.map((a) => a.kind)).toContain('stage-review-round-closed')
  })

  it('treats an accepted finding at or below the threshold as clean', async () => {
    const medium = makeFinding('C1', 'correctness', { severity: 'MEDIUM' })
    await seed({
      rounds: [roundRecord(1, [medium])],
      ledger: [entry(medium)],
      threshold: 'MEDIUM'
    })

    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(true)
  })

  it('is not clean with an open accepted finding above the threshold', async () => {
    await seed({
      rounds: [roundRecord(1, [HIGH_OPEN])],
      ledger: [entry(HIGH_OPEN)],
      threshold: 'MEDIUM'
    })

    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(false)
  })

  it('judges by the effective severity of the ruling, not the reported one', async () => {
    const lowered = entry(HIGH_OPEN, {
      ruling: {
        findingId: 'C1',
        decision: 'accept',
        effectiveSeverity: 'LOW',
        reason: 'minor in practice',
        by: 'orchestrator',
        at: NOW
      }
    })
    await seed({ rounds: [roundRecord(1, [HIGH_OPEN])], ledger: [lowered], threshold: 'LOW' })
    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(true)

    const low = makeFinding('C2', 'correctness', { severity: 'LOW' })
    const raised = entry(low, {
      ruling: {
        findingId: 'C2',
        decision: 'accept',
        effectiveSeverity: 'CRITICAL',
        reason: 'worse than reported',
        by: 'orchestrator',
        at: NOW
      }
    })
    await seed({ rounds: [roundRecord(1, [low])], ledger: [raised], threshold: 'MEDIUM' })
    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(false)
  })

  it('ignores rejected findings and findings a merged packet already fixed', async () => {
    const rejected = makeFinding('C2', 'correctness', { severity: 'CRITICAL' })
    await seed({
      rounds: [
        roundRecord(1, [HIGH_OPEN], { fixPackets: [packet('p1', ['C1'], 'merged')] }),
        roundRecord(2, [rejected])
      ],
      ledger: [
        entry(HIGH_OPEN, { lastSeenRound: 1 }),
        entry(rejected, {
          lastSeenRound: 2,
          ruling: {
            findingId: 'C2',
            decision: 'reject',
            effectiveSeverity: null,
            reason: 'not a bug',
            by: 'orchestrator',
            at: NOW
          }
        })
      ]
    })

    await evaluate()

    expect(reviewState()?.status).toBe('passed')
  })

  it('is not clean while the latest gate is red or missing', async () => {
    await seed({ rounds: [roundRecord(1)], gate: 'failed' })
    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(false)

    await seed({ rounds: [roundRecord(1)] })
    await h.mutateWorkstream((draft) => {
      const review = draft.pipelineRun?.stages['review']?.review
      if (review) {
        review.entryGate = null
      }
    })
    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(false)
  })

  it('is not clean when the round dispatched fix packets', async () => {
    await seed({
      rounds: [roundRecord(1, [], { fixPackets: [packet('p1', [], 'merged')] })]
    })

    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(false)
  })

  it('is not clean before rulings are in or without any round', async () => {
    await seed({ rounds: [] })
    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(false)

    await seed({ rounds: [roundRecord(1, [], { rulingsComplete: false })] })
    expect(isReviewClean(h.getWorkstream(), 'review')).toBe(false)
  })
})

describe('evaluateReviewRound preconditions', () => {
  it('refuses a round that still awaits rulings', async () => {
    await seed({ rounds: [roundRecord(1, [], { rulingsComplete: false })] })

    await expect(evaluate()).rejects.toMatchObject({ reason: 'review_round_not_ready' })
  })

  it('refuses while a fix packet is still in flight', async () => {
    await seed({
      rounds: [roundRecord(1, [HIGH_OPEN], { fixPackets: [packet('p1', ['C1'], 'running')] })],
      ledger: [entry(HIGH_OPEN)]
    })

    await expect(evaluate()).rejects.toMatchObject({ reason: 'review_fix_batch_pending' })
  })

  it('refuses to start another round over a red gate even without fix packets', async () => {
    await seed({ rounds: [roundRecord(1)], gate: 'check-error' })

    await expect(evaluate()).rejects.toMatchObject({ reason: 'review_gate_not_green' })
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('refuses to review over a red fix-batch gate', async () => {
    await seed({
      rounds: [roundRecord(1, [HIGH_OPEN], { fixPackets: [packet('p1', ['C1'], 'merged')] })],
      ledger: [entry(HIGH_OPEN)],
      gate: 'failed'
    })

    await expect(evaluate()).rejects.toMatchObject({ reason: 'review_gate_not_green' })
    expect(h.launchedWorkers).toHaveLength(0)
  })
})

describe('next round', () => {
  function fixedRound(packets: FixPacketRecord[]): LensRoundRecord {
    return roundRecord(1, [HIGH_OPEN], { fixPackets: packets })
  }

  it('opens a closure round from the previous round head after a clean fix batch', async () => {
    await seed({
      rounds: [fixedRound([packet('p1', ['C1'], 'merged')])],
      ledger: [entry(HIGH_OPEN)]
    })

    await evaluate()

    expect(reviewState()?.status).not.toBe('passed')
    expect(reviewState()?.review?.rounds.at(1)).toMatchObject({
      round: 2,
      mode: 'closure',
      rangeBase: 'r1_head',
      rangeHead: NEXT_HEAD
    })
    expect(h.launchedWorkers).toHaveLength(2)
  })

  it('starts each member of a multi-member closure round from its own previous head', async () => {
    h.gitHeads.set(h.webDir, 'head_web_2')
    const previous = roundRecord(1, [HIGH_OPEN], {
      fixPackets: [packet('p1', ['C1'], 'merged')],
      launch: {
        criteria: 'c',
        depth: 'deep',
        memberKey: MEMBER_API,
        memberPath: h.apiDir,
        extraMembers: [
          {
            memberKey: MEMBER_WEB,
            memberPath: h.webDir,
            rangeBase: 'web_old',
            rangeHead: 'web_r1_head'
          }
        ]
      }
    })
    await seed({ rounds: [previous], ledger: [entry(HIGH_OPEN)] })
    await h.mutateWorkstream((draft) => {
      const review = draft.pipelineRun?.stages['review']?.review
      if (review) {
        review.stageStartByMember = { [MEMBER_API]: STAGE_START, [MEMBER_WEB]: 'web_start' }
      }
      draft.members.push({
        hostId: 'local',
        workspaceKey: MEMBER_WEB,
        ownership: 'owned',
        repoIdentity: 'repo-web',
        branch: 'you/qrk-91',
        addedAt: NOW,
        addedBy: 'orchestrator'
      })
    })

    await evaluate()

    const next = reviewState()?.review?.rounds.at(1)
    expect(next).toMatchObject({ mode: 'closure', rangeBase: 'r1_head', rangeHead: NEXT_HEAD })
    expect(next?.launch?.extraMembers).toEqual([
      {
        memberKey: MEMBER_WEB,
        memberPath: h.webDir,
        rangeBase: 'web_r1_head',
        rangeHead: 'head_web_2'
      }
    ])
    expect(h.launchedWorkers.at(0)?.additionalDirectories).toEqual([h.webDir])
  })

  it.each([
    ['stopped for scope', packet('p1', ['C1'], 'stopped', 'scope-violation')],
    ['stopped on a tree mismatch', packet('p1', ['C1'], 'stopped', 'tree-mismatch')],
    ['superseded by a re-plan', packet('p1', ['C1'], 'superseded')]
  ])('reviews the whole stage range again when a packet was %s', async (_label, stray) => {
    await seed({ rounds: [fixedRound([stray])], ledger: [entry(HIGH_OPEN)] })

    await evaluate()

    expect(reviewState()?.review?.rounds.at(1)).toMatchObject({
      round: 2,
      mode: 'full',
      rangeBase: MERGE_BASE,
      rangeHead: NEXT_HEAD
    })
  })

  it('falls back to the stage start for a full round when the merge-base cannot be resolved', async () => {
    mergeBase = null
    await seed({
      rounds: [fixedRound([packet('p1', ['C1'], 'superseded')])],
      ledger: [entry(HIGH_OPEN)]
    })

    await evaluate()

    expect(reviewState()?.review?.rounds.at(1)).toMatchObject({
      mode: 'full',
      rangeBase: STAGE_START
    })
  })

  it('always reviews the whole range when closure rounds are off', async () => {
    await seed({
      rounds: [fixedRound([packet('p1', ['C1'], 'merged')])],
      ledger: [entry(HIGH_OPEN)],
      closureRounds: false
    })

    await evaluate()

    expect(reviewState()?.review?.rounds.at(1)).toMatchObject({
      mode: 'full',
      rangeBase: MERGE_BASE
    })
  })

  it('opens another round for a vetoed finding even when the round had no packets', async () => {
    await seed({
      rounds: [roundRecord(1, [HIGH_OPEN])],
      ledger: [entry(HIGH_OPEN, { ruling: null, vetoedAt: NOW })]
    })

    await evaluate()

    expect(reviewState()?.review?.rounds).toHaveLength(2)
  })

  it('refuses to open a second copy of a round that already exists', async () => {
    await seed({
      rounds: [fixedRound([packet('p1', ['C1'], 'merged')])],
      ledger: [entry(HIGH_OPEN)]
    })
    await evaluate()

    await expect(evaluate()).rejects.toMatchObject({ reason: 'review_round_not_ready' })
    expect(reviewState()?.review?.rounds).toHaveLength(2)
  })
})

describe('recurring findings', () => {
  const first = makeFinding('C1', 'correctness')
  const second = makeFinding('C2', 'correctness')
  const third = makeFinding('C3', 'correctness')

  function threeRounds(middle: Finding) {
    return [
      roundRecord(1, [first], { fixPackets: [packet('p1', ['C1'], 'merged')] }),
      roundRecord(2, [middle], { fixPackets: [packet('p2', [middle.id], 'merged')] }),
      roundRecord(3, [third])
    ]
  }

  function ledger(middle: Finding) {
    return [
      entry(first),
      entry(middle, { firstRound: 2, lastSeenRound: 2, seenInRounds: [2] }),
      entry(third, { firstRound: 3, lastSeenRound: 3, seenInRounds: [3] })
    ]
  }

  it('wakes the orchestrator when the same category and location is accepted in rounds r-2, r-1 and r', async () => {
    await seed({ rounds: threeRounds(second), ledger: ledger(second) })

    await evaluate()

    expect(signalKinds(h)).toContain('stage-finding-recurring')
  })

  it('stays quiet when the location moved in between', async () => {
    const moved = makeFinding('C2', 'correctness', { location: 'src/other.ts:3' })
    await seed({ rounds: threeRounds(moved), ledger: ledger(moved) })

    await evaluate()

    expect(signalKinds(h)).not.toContain('stage-finding-recurring')
  })

  it('stays quiet before round 3', async () => {
    await seed({
      rounds: [
        roundRecord(1, [first], { fixPackets: [packet('p1', ['C1'], 'merged')] }),
        roundRecord(2, [second])
      ],
      ledger: [entry(first), entry(second, { lastSeenRound: 2, seenInRounds: [2] })]
    })

    await evaluate()

    expect(signalKinds(h)).not.toContain('stage-finding-recurring')
  })
})

describe('round cap', () => {
  function cappedRounds(finding: Finding) {
    return [
      roundRecord(1, [], { fixPackets: [packet('p1', [], 'merged')] }),
      roundRecord(2, [finding])
    ]
  }

  function capEntry(finding: Finding, effectiveSeverity: Severity | null) {
    return entry(finding, {
      firstRound: 2,
      lastSeenRound: 2,
      seenInRounds: [2],
      ruling: {
        findingId: finding.id,
        decision: 'accept',
        effectiveSeverity,
        reason: 'real',
        by: 'orchestrator',
        at: NOW
      }
    })
  }

  it('files a floor decision when an accepted HIGH is still open (SC-7)', async () => {
    await seed({
      rounds: cappedRounds(HIGH_OPEN),
      ledger: [capEntry(HIGH_OPEN, null)],
      roundCap: 2
    })

    await evaluate()

    expect(roundCapDecisions()).toHaveLength(1)
    expect(roundCapDecisions().at(0)).toMatchObject({ floor: 'required-stage' })
    expect(reviewState()?.status).toBe('waiting-on-you')
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('files a floor decision when a ruling raised a reported MEDIUM to CRITICAL', async () => {
    const medium = makeFinding('C1', 'correctness', { severity: 'MEDIUM' })
    await seed({
      rounds: cappedRounds(medium),
      ledger: [capEntry(medium, 'CRITICAL')],
      roundCap: 2
    })

    await evaluate()

    expect(roundCapDecisions().at(0)).toMatchObject({ floor: 'required-stage' })
  })

  it('files a non-floor decision when only MEDIUM findings are open', async () => {
    const medium = makeFinding('C1', 'correctness', { severity: 'MEDIUM' })
    await seed({
      rounds: cappedRounds(medium),
      ledger: [capEntry(medium, null)],
      roundCap: 2
    })

    await evaluate()

    expect(roundCapDecisions()).toHaveLength(1)
    expect(roundCapDecisions().at(0)?.floor).toBeNull()
  })

  it('does not floor when a HIGH was ruled down to MEDIUM', async () => {
    await seed({
      rounds: cappedRounds(HIGH_OPEN),
      ledger: [capEntry(HIGH_OPEN, 'MEDIUM')],
      roundCap: 2
    })

    await evaluate()

    expect(roundCapDecisions().at(0)?.floor).toBeNull()
  })

  it('does not file a second decision while the first is unsettled', async () => {
    await seed({
      rounds: cappedRounds(HIGH_OPEN),
      ledger: [capEntry(HIGH_OPEN, null)],
      roundCap: 2
    })

    await evaluate()
    await evaluate()

    expect(roundCapDecisions()).toHaveLength(1)
  })

  it('opens another round instead when extra rounds were granted', async () => {
    await seed({
      rounds: cappedRounds(HIGH_OPEN),
      ledger: [capEntry(HIGH_OPEN, null)],
      roundCap: 2,
      extraRounds: 1
    })

    await evaluate()

    expect(roundCapDecisions()).toHaveLength(0)
    expect(reviewState()?.review?.rounds).toHaveLength(3)
  })

  it('passes a clean round at the cap without a decision', async () => {
    await seed({ rounds: [roundRecord(1), roundRecord(2)], roundCap: 2 })

    await evaluate()

    expect(reviewState()?.status).toBe('passed')
    expect(roundCapDecisions()).toHaveLength(0)
  })
})
