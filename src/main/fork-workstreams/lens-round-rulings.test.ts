import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  FixPacketSpec,
  Ruling,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { submitFixPackets, submitRulings, vetoRuling } from './lens-round'
import {
  currentRoundOf,
  reportedRound,
  reportFor,
  runningRecord,
  runtimeCtx,
  seedRun,
  startRound,
  type Harness
} from './lens-round-test-fixtures'
import {
  createHarness,
  MEMBER_API,
  ORCH_CALLER,
  UNVERIFIED_CALLER,
  USER_CALLER
} from './pipeline-test-harness'
import { ScopeLockedError, type DispatchInput, type ScopedWorker } from './scoped-worker'

let h: Harness

beforeEach(async () => {
  h = createHarness()
  await seedRun(h)
})

afterEach(() => h.cleanup())

function ruling(findingId: string, decision: 'accept' | 'reject', overrides: Partial<Ruling> = {}) {
  const base: Ruling = {
    findingId,
    decision,
    effectiveSeverity: null,
    reason: `${decision} ${findingId}`,
    by: 'ignored',
    at: 'ignored',
    ...overrides
  }
  return base
}

function rule(decisions: Record<string, 'accept' | 'reject'> = { C1: 'accept', S1: 'accept' }) {
  return submitRulings(
    runtimeCtx(h),
    undefined,
    { rulings: Object.entries(decisions).map(([id, decision]) => ruling(id, decision)) },
    ORCH_CALLER
  )
}

async function ruledRound(decisions?: Record<string, 'accept' | 'reject'>) {
  await reportedRound(h)
  await rule(decisions)
}

function packet(id: string, findingIds: string[], scopeFiles: string[]): FixPacketSpec {
  return {
    id,
    findingIds,
    scopeFiles,
    acceptance: ['pnpm test a'],
    brief: `Fix ${id} carefully`,
    memberKey: MEMBER_API
  }
}

function fakeWorker(dispatch?: ScopedWorker['dispatch']) {
  const dispatched: DispatchInput[] = []
  const discarded: TaskRunRecord[] = []
  const worker: ScopedWorker = {
    dispatch:
      dispatch ??
      (async (input) => {
        dispatched.push(input)
        return runningRecord(input.taskId)
      }),
    evaluateReturn: async () => ({ outcome: 'head-moved' }),
    merge: async () => ({ error: 'conflict' }),
    discard: async (record) => {
      discarded.push(record)
    }
  }
  return { worker, dispatched, discarded }
}

function dispatchPlan(overrides: { width?: number; heldLockPaths?: ReadonlySet<string> } = {}) {
  const member = h.getWorkstream().members[0]!
  return {
    cast: { agent: 'claude' as const, model: null, effort: null },
    width: 2,
    targets: {
      [MEMBER_API]: { member, memberPath: h.apiDir, memberKind: 'git' as const, base: 'green1' }
    },
    ...overrides
  }
}

function submitPackets(
  packets: FixPacketSpec[],
  worker: ScopedWorker,
  overrides: { width?: number; heldLockPaths?: ReadonlySet<string> } = {}
) {
  return submitFixPackets(
    runtimeCtx(h),
    undefined,
    { packets, ...dispatchPlan(overrides) },
    ORCH_CALLER,
    worker
  )
}

function ledgerEntry(findingId: string) {
  return h.getWorkstream().rulingsLedger!.find((e) => e.finding.id === findingId)!
}

describe('submitRulings', () => {
  it('is orchestrator only', async () => {
    await reportedRound(h)

    await expect(
      submitRulings(runtimeCtx(h), 'ws_1', { rulings: [] }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    await expect(
      submitRulings(runtimeCtx(h), 'ws_1', { rulings: [] }, { agentSessionId: 'someone' })
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
  })

  it('refuses until every lens has reported', async () => {
    await startRound(h)
    await reportFor(h, 'correctness')

    await expect(rule({})).rejects.toMatchObject({ reason: 'lens_round_not_ready' })
  })

  it('requires a ruling for every finding of the round and changes nothing otherwise', async () => {
    await reportedRound(h)
    const before = h.getWorkstream()

    await expect(rule({ C1: 'accept' })).rejects.toMatchObject({
      reason: 'rulings_incomplete',
      data: { missing: ['S1'] }
    })

    expect(h.getWorkstream()).toEqual(before)
    expect(currentRoundOf(h).rulingsComplete).toBe(false)
  })

  it('refuses a ruling for a finding that is not in the round', async () => {
    await reportedRound(h)

    await expect(rule({ C1: 'accept', S1: 'accept', X9: 'reject' })).rejects.toMatchObject({
      reason: 'ruling_unknown_finding'
    })
    expect(ledgerEntry('C1').ruling).toBeNull()
  })

  it('stamps the rulings onto the ledger, marks the round complete and refuses a second set', async () => {
    await reportedRound(h)

    await submitRulings(
      runtimeCtx(h),
      undefined,
      {
        rulings: [
          ruling('C1', 'accept', { effectiveSeverity: 'LOW' }),
          ruling('S1', 'reject', { reason: 'covered elsewhere' })
        ]
      },
      ORCH_CALLER
    )

    expect(ledgerEntry('C1').ruling).toMatchObject({
      decision: 'accept',
      effectiveSeverity: 'LOW',
      by: 'orchestrator'
    })
    expect(ledgerEntry('C1').ruling?.at).not.toBe('ignored')
    expect(ledgerEntry('S1').ruling).toMatchObject({
      decision: 'reject',
      reason: 'covered elsewhere'
    })
    expect(currentRoundOf(h).rulingsComplete).toBe(true)
    await expect(rule()).rejects.toMatchObject({ reason: 'rulings_already_submitted' })
  })
})

describe('submitFixPackets', () => {
  it('needs rulings first and the orchestrator as caller', async () => {
    await reportedRound(h)
    const { worker } = fakeWorker()

    await expect(
      submitPackets([packet('p1', ['C1', 'S1'], ['src/a.ts'])], worker)
    ).rejects.toMatchObject({ reason: 'rulings_incomplete' })

    await rule()
    await expect(
      submitFixPackets(
        runtimeCtx(h),
        'ws_1',
        { packets: [], ...dispatchPlan() },
        { agentSessionId: 'someone' },
        worker
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
  })

  it('requires every accepted finding in exactly one packet', async () => {
    await ruledRound()
    const { worker, dispatched } = fakeWorker()

    await expect(submitPackets([packet('p1', ['C1'], ['src/a.ts'])], worker)).rejects.toMatchObject(
      {
        reason: 'fix_packets_incomplete',
        data: { uncovered: ['S1'], unexpected: [] }
      }
    )
    await expect(
      submitPackets(
        [packet('p1', ['C1', 'S1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
        worker
      )
    ).rejects.toMatchObject({ reason: 'fix_packets_incomplete', data: { unexpected: ['S1'] } })

    expect(dispatched).toEqual([])
    expect(currentRoundOf(h).fixPackets).toEqual([])
  })

  it('needs no packet for a rejected finding and refuses to carry one', async () => {
    await ruledRound({ C1: 'accept', S1: 'reject' })
    const { worker, dispatched } = fakeWorker()

    await expect(
      submitPackets([packet('p1', ['C1', 'S1'], ['src/a.ts'])], worker)
    ).rejects.toMatchObject({ reason: 'fix_packets_incomplete' })
    await submitPackets([packet('p1', ['C1'], ['src/a.ts'])], worker)

    expect(dispatched).toHaveLength(1)
  })

  it('rejects packets whose scope files intersect, before dispatching or storing anything', async () => {
    await ruledRound()
    const { worker, dispatched } = fakeWorker()
    const before = h.getWorkstream()

    await expect(
      submitPackets(
        [
          packet('p1', ['C1'], ['src/a.ts', 'src/shared.ts']),
          packet('p2', ['S1'], ['src/shared.ts'])
        ],
        worker
      )
    ).rejects.toMatchObject({
      reason: 'fix_packets_overlap',
      data: { paths: ['src/shared.ts'] }
    })

    expect(dispatched).toEqual([])
    expect(h.getWorkstream()).toEqual(before)
  })

  it('treats files held by other running work as an overlap', async () => {
    await ruledRound()
    const { worker, dispatched } = fakeWorker()

    await expect(
      submitPackets(
        [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
        worker,
        { heldLockPaths: new Set(['src/b.ts']) }
      )
    ).rejects.toMatchObject({ reason: 'fix_packets_overlap' })
    expect(dispatched).toEqual([])
  })

  it('dispatches each packet as a fix scoped worker and records its running record', async () => {
    await ruledRound()
    const { worker, dispatched } = fakeWorker()

    await submitPackets(
      [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
      worker
    )

    expect(dispatched.map((d) => d.kind)).toEqual(['fix', 'fix'])
    expect(dispatched[0]).toMatchObject({
      base: 'green1',
      scopeFiles: ['src/a.ts'],
      acceptance: ['pnpm test a'],
      cast: { agent: 'claude', model: null, effort: null },
      memberPath: h.apiDir,
      attempt: 1
    })
    expect(dispatched[0]!.contract).toContain('Fix p1 carefully')
    expect(dispatched[0]!.contract).toContain('C1')
    expect(dispatched[0]!.contract).toContain('Detail for C1')
    expect(dispatched[0]!.contract).not.toContain('S1')
    const stored = currentRoundOf(h).fixPackets
    expect(stored.map((p) => [p.id, p.record.status])).toEqual([
      ['p1', 'running'],
      ['p2', 'running']
    ])
    expect(stored[0]).toMatchObject({ findingIds: ['C1'], scopeFiles: ['src/a.ts'] })
  })

  it('dispatches only up to the width and keeps the rest pending', async () => {
    await ruledRound()
    const { worker, dispatched } = fakeWorker()

    await submitPackets(
      [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
      worker,
      { width: 1 }
    )

    expect(dispatched).toHaveLength(1)
    expect(currentRoundOf(h).fixPackets.map((p) => p.record.status)).toEqual(['running', 'pending'])
  })

  it('records a packet whose dispatch was refused as stopped and still dispatches the others', async () => {
    await ruledRound()
    const { worker } = fakeWorker(async (input) => {
      if (input.taskId.endsWith('p1')) {
        throw new ScopeLockedError(['src/a.ts'])
      }
      return runningRecord(input.taskId)
    })

    await submitPackets(
      [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
      worker
    )

    const [first, second] = currentRoundOf(h).fixPackets
    expect(first!.record).toMatchObject({ status: 'stopped' })
    expect(first!.record.stopReason).toContain('src/a.ts')
    expect(second!.record.status).toBe('running')
  })

  it('refuses a packet for a member with no dispatch target and duplicate packet ids', async () => {
    await ruledRound()
    const { worker, dispatched } = fakeWorker()

    await expect(
      submitPackets(
        [
          { ...packet('p1', ['C1'], ['src/a.ts']), memberKey: 'worktree:elsewhere' },
          packet('p2', ['S1'], ['src/b.ts'])
        ],
        worker
      )
    ).rejects.toMatchObject({ reason: 'fix_packet_member_unknown' })
    await expect(
      submitPackets(
        [packet('p1', ['C1'], ['src/a.ts']), packet('p1', ['S1'], ['src/b.ts'])],
        worker
      )
    ).rejects.toMatchObject({ reason: 'fix_packet_id_duplicate' })
    expect(dispatched).toEqual([])
  })

  it('re-checks coverage against the stored round, so a stale snapshot cannot cover a finding twice', async () => {
    await ruledRound()
    const ctx = runtimeCtx(h)
    const snapshot = ctx.deps.workstreams.get('ws_1')
    const staleCtx = {
      ...ctx,
      deps: { ...ctx.deps, workstreams: { ...ctx.deps.workstreams, get: () => snapshot } }
    }
    const { worker } = fakeWorker()
    const submitStale = (packets: FixPacketSpec[]) =>
      submitFixPackets(staleCtx, undefined, { packets, ...dispatchPlan() }, ORCH_CALLER, worker)

    await submitStale([packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])])
    await expect(
      submitStale([packet('p3', ['C1'], ['src/c.ts']), packet('p4', ['S1'], ['src/d.ts'])])
    ).rejects.toMatchObject({
      reason: 'fix_packets_incomplete',
      data: { uncovered: [], unexpected: ['C1', 'S1'] }
    })

    expect(currentRoundOf(h).fixPackets.map((p) => p.id)).toEqual(['p1', 'p2'])
  })

  it('lets a replacement packet cover a finding whose packet stopped, with a new id', async () => {
    await ruledRound()
    const { worker } = fakeWorker(async (input) => {
      if (input.taskId.endsWith('p1')) {
        throw new ScopeLockedError(['src/a.ts'])
      }
      return runningRecord(input.taskId)
    })
    await submitPackets(
      [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
      worker
    )

    const retry = fakeWorker()
    await submitPackets([packet('p3', ['C1'], ['src/a.ts'])], retry.worker)

    expect(currentRoundOf(h).fixPackets.map((p) => [p.id, p.record.status])).toEqual([
      ['p1', 'stopped'],
      ['p2', 'running'],
      ['p3', 'running']
    ])
  })

  it('refuses a replacement for a finding whose packet is still running', async () => {
    await ruledRound()
    const { worker } = fakeWorker()
    await submitPackets(
      [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
      worker
    )

    await expect(submitPackets([packet('p3', ['C1'], ['src/c.ts'])], worker)).rejects.toMatchObject(
      { reason: 'fix_packets_incomplete', data: { unexpected: ['C1'] } }
    )
  })

  it('frees the scope of a stopped packet but keeps its id reserved', async () => {
    await ruledRound({ C1: 'accept', S1: 'reject' })
    const stopper = fakeWorker(async () => {
      throw new ScopeLockedError(['src/a.ts'])
    })
    await submitPackets([packet('p1', ['C1'], ['src/a.ts'])], stopper.worker)
    const { worker } = fakeWorker()

    await expect(submitPackets([packet('p1', ['C1'], ['src/b.ts'])], worker)).rejects.toMatchObject(
      { reason: 'fix_packet_id_duplicate' }
    )
    await submitPackets([packet('p2', ['C1'], ['src/a.ts', 'src/b.ts'])], worker)

    expect(currentRoundOf(h).fixPackets.map((p) => p.id)).toEqual(['p1', 'p2'])
  })

  it('discards dispatched work when the records cannot be committed', async () => {
    await ruledRound()
    const { worker, discarded } = fakeWorker(async (input) => {
      await h.mutateWorkstream((draft) => {
        draft.pipelineRun!.status = 'stopped'
      })
      return runningRecord(input.taskId)
    })

    await expect(
      submitPackets(
        [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
        worker
      )
    ).rejects.toMatchObject({ reason: 'pipeline_not_active' })

    expect(discarded).toHaveLength(2)
  })
})

describe('vetoRuling', () => {
  it('accepts only the user transport', async () => {
    await ruledRound({ C1: 'accept', S1: 'reject' })
    const before = h.getWorkstream()

    for (const caller of [ORCH_CALLER, UNVERIFIED_CALLER, { agentSessionId: 'worker_1' }]) {
      await expect(
        vetoRuling(runtimeCtx(h), 'ws_1', { findingId: 'S1' }, caller)
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    }
    expect(h.getWorkstream()).toEqual(before)
  })

  it('marks the entry vetoed, leaves running packets alone, and is idempotent', async () => {
    await ruledRound({ C1: 'accept', S1: 'reject' })
    const { worker } = fakeWorker()
    await submitPackets([packet('p1', ['C1'], ['src/a.ts'])], worker)
    const packetsBefore = currentRoundOf(h).fixPackets

    await vetoRuling(runtimeCtx(h), 'ws_1', { findingId: 'S1' }, USER_CALLER)
    const firstStamp = ledgerEntry('S1').vetoedAt
    await vetoRuling(runtimeCtx(h), 'ws_1', { findingId: 'S1' }, USER_CALLER)

    expect(firstStamp).not.toBeNull()
    expect(ledgerEntry('S1').vetoedAt).toBe(firstStamp)
    expect(ledgerEntry('C1').vetoedAt).toBeNull()
    expect(currentRoundOf(h).fixPackets).toEqual(packetsBefore)
  })

  it('refuses unknown and unruled findings', async () => {
    await reportedRound(h)

    await expect(
      vetoRuling(runtimeCtx(h), 'ws_1', { findingId: 'Z9' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'finding_not_found' })
    await expect(
      vetoRuling(runtimeCtx(h), 'ws_1', { findingId: 'C1' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'finding_not_ruled' })
    expect(ledgerEntry('C1').vetoedAt).toBeNull()
  })

  it('makes the vetoed finding part of the next packet batch', async () => {
    await ruledRound({ C1: 'accept', S1: 'reject' })
    await vetoRuling(runtimeCtx(h), 'ws_1', { findingId: 'S1' }, USER_CALLER)
    const { worker, dispatched } = fakeWorker()

    await expect(submitPackets([packet('p1', ['C1'], ['src/a.ts'])], worker)).rejects.toMatchObject(
      { reason: 'fix_packets_incomplete', data: { uncovered: ['S1'] } }
    )
    await submitPackets(
      [packet('p1', ['C1'], ['src/a.ts']), packet('p2', ['S1'], ['src/b.ts'])],
      worker
    )

    expect(dispatched).toHaveLength(2)
  })

  it('queues a veto cast after the first batch for a follow-up batch only', async () => {
    await ruledRound({ C1: 'accept', S1: 'reject' })
    const { worker, dispatched } = fakeWorker()
    await submitPackets([packet('p1', ['C1'], ['src/a.ts'])], worker)
    await vetoRuling(runtimeCtx(h), 'ws_1', { findingId: 'S1' }, USER_CALLER)

    await submitPackets([packet('p2', ['S1'], ['src/b.ts'])], worker)

    expect(dispatched.map((d) => d.scopeFiles)).toEqual([['src/a.ts'], ['src/b.ts']])
    expect(currentRoundOf(h).fixPackets.map((p) => p.id)).toEqual(['p1', 'p2'])
  })
})
