import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { sessionReaderOf } from './loop-attempt-spending'
import { loopBudgetSummary } from './loop-budget-accounting'
import { LoopBudgetLedger, type LoopWorkRequest } from './loop-budget-ledger'
import { LoopBudgetStore } from './loop-budget-store'
import { adaptiveLoop, TESTS_PASS } from './loop-budget.test-support'
import { LoopDatabase } from './loop-database'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import type { LoopRaceRequest } from './loop-race-requests'
import { LoopStore } from './loop-store'

const LOOP = 'loop-1'
const HOST_CHECK = { kind: 'check', signalId: 'tests', timeoutMs: 1000 } as const

let directory: string
const open: LoopDatabase[] = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'loop-race-'))
})

afterEach(() => {
  closeHarnessDatabases()
  for (const database of open.splice(0)) {
    database.close()
  }
  rmSync(directory, { recursive: true, force: true })
})

/** One process of the loop's host. A second call is another process, or the same one restarted. */
function connect() {
  const database = new LoopDatabase(directory)
  open.push(database)
  const store = new LoopStore(database, () => 1000)
  const ledger = new LoopBudgetLedger(database, new LoopBudgetStore(database), () => 1000)
  const read = () => {
    const loop = store.getLoop(LOOP)
    if (!loop) {
      throw new Error('the loop is gone')
    }
    return { loop, ...ledger.read(loop) }
  }
  const cost = () => {
    const { loop, ...budget } = read()
    return loopBudgetSummary(loop, budget).costMicros
  }
  return { store, ledger, read, cost }
}

type Connection = ReturnType<typeof connect>

function insertLoop({ store }: Connection, config: Partial<LoopConfig>): void {
  store.insertLoop({
    id: LOOP,
    worktreeId: 'wt-1',
    workspaceKind: 'git',
    executionHostId: 'local',
    name: 'Fix tests',
    slug: 'fix-tests-1',
    agent: 'claude',
    preset: 'until-done',
    state: 'paused',
    config: {
      promptSource: { kind: 'repeat', body: 'go' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'continue',
      done: {},
      caps: {},
      noProgress: false,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false,
      adaptive: TESTS_PASS,
      ...config
    }
  })
}

const requestOf = (raceId: string, workers: number, workerCostUsd = 1): LoopRaceRequest => ({
  raceId,
  race: raceOf(workers, { workerCostUsd })
})
const work = (n: number): LoopWorkRequest => ({
  n,
  attempt: 0,
  isRetry: false,
  attempts: [],
  noProgress: false
})

function reserve({ ledger }: Connection, request: LoopRaceRequest): string[] {
  const reserved = ledger.reserveRace(LOOP, request)
  if (!reserved.ok) {
    throw new Error(`refused: ${reserved.refusal}`)
  }
  return reserved.opIds
}

function send({ ledger }: Connection, opId: string, session: string): void {
  expect(ledger.dispatch(LOOP, opId)).toBeNull()
  ledger.bindSession(LOOP, opId, {
    sourceKey: `codex:${session}`,
    baseline: { costUsd: 0, isPartial: false }
  })
}

function settle({ ledger }: Connection, opId: string, session: string, costUsd: number): void {
  ledger.settleWorker(LOOP, opId, {
    total: { sourceKey: `codex:${session}`, costUsd, isPartial: false },
    isFinal: true,
    activeMs: 500
  })
}

describe('holding a race', () => {
  it('holds every worker or none', () => {
    const host = connect()
    insertLoop(host, { race: raceOf(3), caps: { maxCostUsd: 2.5 } })
    expect(host.ledger.reserveRace(LOOP, requestOf('r1', 3))).toEqual({
      ok: false,
      refusal: 'limit-reached',
      dimension: 'costMicros'
    })
    expect(host.read().operations).toEqual([])
    expect(host.ledger.events(LOOP)[0]).toMatchObject({ kind: 'refused' })

    const [first] = reserve(host, requestOf('r2', 3, 0.8))
    expect(host.cost()).toMatchObject({ held: 2_400_000 })
    // asking again after a lost answer holds nothing more
    expect(reserve(host, requestOf('r2', 3, 0.8))[0]).toBe(first)
    expect(host.cost()).toMatchObject({ held: 2_400_000 })
  })

  it('spends the last share once across two connections and a restart', async () => {
    const before = connect()
    insertLoop(before, { race: raceOf(3), caps: { maxCostUsd: 3 } })
    const [sent = '', ...unsent] = reserve(before, requestOf('r1', 3))
    send(before, sent, 'session-1')

    const [after, other] = [connect(), connect()]
    after.ledger.recover(LOOP)
    expect(after.cost()).toMatchObject({ held: 1_000_000 })
    // the process that is gone may still try to send what it held
    for (const opId of unsent) {
      expect(before.ledger.dispatch(LOOP, opId)).not.toBeNull()
    }
    // the sent worker may have used its whole share, so only two are left
    expect(after.ledger.reserveRace(LOOP, requestOf('r2', 3))).toMatchObject({ ok: false })
    reserve(other, requestOf('r3', 2))
    expect(after.ledger.reserveRace(LOOP, requestOf('r4', 2))).toMatchObject({ ok: false })
    other.ledger.recover(LOOP)

    const { loop } = after.read()
    const readSession = async () => ({ costUsd: 0.25, isPartial: false, isFinal: true })
    expect(await after.ledger.readLateUsage(loop, readSession)).toBe(true)
    expect(after.cost()).toMatchObject({ spent: 250_000, held: 0, remaining: 2_750_000 })
    reserve(after, requestOf('r5', 2, 1.375))
    expect(other.ledger.reserveRace(LOOP, requestOf('r6', 2, 0.01))).toMatchObject({ ok: false })
  })

  it('allows as many workers as the saved settings race, unless a limit was chosen', () => {
    insertLoop(connect(), { race: raceOf(3) })
    const host = connect()
    expect(host.ledger.reserveRace(LOOP, requestOf('r1', 4))).toMatchObject({
      refusal: 'concurrency-limit'
    })
    const { config } = host.read().loop
    host.store.updateLoop(LOOP, { config: { ...config, budget: { maxConcurrency: 2 } } })
    expect(host.ledger.reserveRace(LOOP, requestOf('r2', 3))).toMatchObject({
      refusal: 'concurrency-limit'
    })
    reserve(host, requestOf('r3', 2))
  })

  it('counts the check of the start, and leaves the time of the final check free', () => {
    const host = connect()
    // two workers with ten minutes and a check of one minute each, then the final check
    const caps = (maxActiveMinutes: number) => ({ race: raceOf(2), caps: { maxActiveMinutes } })
    insertLoop(host, caps(23))
    const refusalNow = () => host.ledger.raceRefusal(host.read().loop, requestOf('r1', 2))
    expect(refusalNow()).toEqual({ refusal: 'final-check-reserve', dimension: 'activeMs' })
    host.store.updateLoop(LOOP, { config: { ...host.read().loop.config, ...caps(24) } })
    expect(refusalNow()).toBeNull()
    expect(host.read().operations).toEqual([])
  })

  it('keeps the time of a critic once, for the final check, and not in every share', () => {
    const host = connect()
    const agents: LoopAgentPlan = {
      version: 1,
      exploration: 'keep-going',
      pool: [],
      maxChanges: 4,
      critic: {
        agent: 'claude',
        model: 'opus',
        artifacts: [{ id: 'diff', kind: 'diff' }],
        maxRounds: 3
      }
    }
    // the same race as above, whose final check now takes the critic's two minutes more
    const caps = (maxActiveMinutes: number) => ({
      agents,
      race: raceOf(2),
      caps: { maxActiveMinutes }
    })
    insertLoop(host, caps(25))
    const refusalNow = () => host.ledger.raceRefusal(host.read().loop, requestOf('r1', 2))
    expect(refusalNow()).toEqual({ refusal: 'final-check-reserve', dimension: 'activeMs' })
    host.store.updateLoop(LOOP, { config: { ...host.read().loop.config, ...caps(26) } })
    expect(refusalNow()).toBeNull()
  })

  it('takes one iteration for each worker', () => {
    const host = connect()
    insertLoop(host, { race: raceOf(3), caps: { maxIterations: 2 } })
    expect(host.ledger.reserveRace(LOOP, requestOf('r1', 3))).toMatchObject({
      refusal: 'iterations-limit'
    })
    reserve(host, requestOf('r2', 2))
    expect(host.ledger.reserveWorker(LOOP, work(1)).ok).toBe(false)
  })
})

describe('a check of one worker', () => {
  it('names the worker whose files it checks, and by default the loop itself', () => {
    const host = connect()
    insertLoop(host, { race: raceOf(2) })
    const own = host.ledger.reserveWorker(LOOP, work(1))
    if (!own.ok) {
      throw new Error('refused')
    }
    send(host, own.opId, 'own')
    settle(host, own.opId, 'own', 0.1)
    const [first = '', second = ''] = reserve(host, requestOf('r1', 2))
    send(host, first, 's1')
    settle(host, first, 's1', 0.1)

    const verified = (verifies?: string) => {
      const round = { loopId: LOOP, reason: 'verify', verifies } as const
      const call = host.ledger.startCall(round, HOST_CHECK)
      if (!call.ok) {
        return call
      }
      host.ledger.finishCall(round, call.opId, { usage: null, elapsedMs: 5 })
      return host.read().state.operations[call.opId]?.request
    }
    expect(verified(first)).toMatchObject({ round: first, pool: 'final' })
    expect(verified()).toMatchObject({ round: own.opId, pool: 'final' })
    // nothing was sent for it, so there is nothing to check
    expect(verified(second)).toEqual({ ok: false, refusal: 'round-invalid' })
  })
})

describe('usage read after a race', () => {
  it('follows every worker of the last race', async () => {
    const host = connect()
    insertLoop(host, { race: raceOf(3) })
    const opIds = reserve(host, requestOf('r1', 3))
    opIds.slice(0, 2).forEach((opId, index) => {
      send(host, opId, `s${index}`)
      settle(host, opId, `s${index}`, 0.1)
    })
    const followed: string[] = []
    await host.ledger.readLateUsage(host.read().loop, async ({ opId }) => {
      followed.push(opId)
      return { costUsd: 0.4, isPartial: false, isFinal: true }
    })
    expect(followed.sort()).toEqual(opIds.slice(0, 2))
    expect(host.cost()).toMatchObject({ spent: 800_000 })
  })

  it("reads a worker's session where it ran, never as the loop's own", async () => {
    const h = createHarness({ paid: true, config: adaptiveLoop({ race: raceOf(2) }) })
    h.tools.readSessionUsage.mockResolvedValue({ costUsd: 0.5, totalTokens: 10 })
    const [opId = ''] = reserve({ ...connect(), ledger: h.ledger }, requestOf('r1', 2))
    const read = (isOver?: boolean) =>
      sessionReaderOf({
        ...h.deps,
        ...(isOver === undefined
          ? {}
          : { raceWorker: () => ({ agent: 'codex', worktreeId: 'wt-worker', isOver }) })
      })({ opId, sourceKey: 'codex:s1', loop: h.row() })

    expect(await read()).toBeNull()
    expect(h.tools.readSessionUsage).not.toHaveBeenCalled()
    expect(await read(false)).toMatchObject({ costUsd: 0.5, isFinal: false })
    expect(await read(true)).toMatchObject({ costUsd: 0.5, isFinal: true })
    expect(h.tools.readSessionUsage).toHaveBeenLastCalledWith('s1', 'wt-worker', 'codex')
  })
})
