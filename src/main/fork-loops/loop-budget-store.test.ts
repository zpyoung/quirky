import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LoopBudgetLedger, type LoopWorkRequest } from './loop-budget-ledger'
import { LoopBudgetStore, REFUSALS_KEPT } from './loop-budget-store'
import { TESTS_PASS } from './loop-budget.test-support'
import { LoopDatabase, type StoredLoop } from './loop-database'
import { LoopStore } from './loop-store'

let directory: string
const open: LoopDatabase[] = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'loop-budget-'))
})

afterEach(() => {
  for (const database of open.splice(0)) {
    database.close()
  }
  rmSync(directory, { recursive: true, force: true })
})

function connect() {
  const database = new LoopDatabase(directory)
  open.push(database)
  const store = new LoopStore(database, () => 1000)
  const budgets = new LoopBudgetStore(database, () => 1000)
  return { database, store, budgets, ledger: new LoopBudgetLedger(database, budgets, () => 1000) }
}

type Connection = ReturnType<typeof connect>

function insertLoop({ store }: Connection, maxIterations: number): StoredLoop {
  return store.insertLoop({
    id: 'loop-1',
    worktreeId: 'folder:f1',
    workspaceKind: 'folder',
    executionHostId: 'local',
    name: 'Fix tests',
    slug: 'fix-tests-1',
    agent: 'claude',
    preset: 'until-done',
    state: 'running',
    config: {
      promptSource: { kind: 'repeat', body: 'go' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'continue',
      done: {},
      caps: { maxIterations },
      noProgress: false,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false,
      adaptive: TESTS_PASS
    }
  })
}

const work = (n: number): LoopWorkRequest => ({
  n,
  attempt: 0,
  isRetry: false,
  attempts: [],
  noProgress: false
})

function finishTurn({ ledger }: Connection, n: number, costUsd: number | null, isFinal = true) {
  const reserved = ledger.reserveWorker('loop-1', work(n))
  if (!reserved.ok) {
    throw new Error(`refused: ${reserved.pause.reason}`)
  }
  const { opId } = reserved
  const sourceKey = `claude:session-${n}`
  ledger.dispatch('loop-1', opId)
  ledger.bindSession('loop-1', opId, { sourceKey, baselineUsd: 0 })
  ledger.settleWorker('loop-1', opId, {
    total: costUsd === null ? null : { sourceKey, costUsd },
    isFinal,
    activeMs: 500
  })
  return opId
}

it('gives the last allowance to one of two connections', () => {
  const first = connect()
  const loop = insertLoop(first, 2)
  const second = connect()
  finishTurn(first, 1, 0.1)
  expect(first.ledger.gate(loop, work(2), null).work).toBeNull()
  expect(second.ledger.gate(loop, work(2), null).work).toBeNull()

  expect(second.ledger.reserveWorker('loop-1', work(2)).ok).toBe(true)
  expect(first.ledger.reserveWorker('loop-1', work(2)).ok).toBe(false)
  const { state } = first.budgets.read(loop)
  expect(Object.values(state.operations).map((record) => record.state)).toEqual([
    'settled',
    'reserved'
  ])
})

it('reads back what it wrote, with the quality of every amount', () => {
  const before = connect()
  const loop = insertLoop(before, 5)
  const operations = [
    finishTurn(before, 1, 0.1),
    finishTurn(before, 2, 0.2, false),
    finishTurn(before, 3, null)
  ]
  const written = before.budgets.read(loop)
  before.database.close()

  const after = connect()
  expect(after.budgets.read(loop)).toEqual(written)
  expect(operations.map((opId) => written.state.operations[opId]?.state)).toEqual([
    'settled',
    'uncertain',
    'uncertain'
  ])
  expect([1, 2, 3].map((n) => after.ledger.attemptCost(loop, { n, attempt: 0 }))).toMatchObject([
    { micros: 100_000, quality: 'estimated' },
    { micros: 200_000, quality: 'partial' },
    { micros: null, quality: 'unavailable' }
  ])
  expect(after.store.getLoop('loop-1')).toMatchObject({ activeMs: 1500, costUsd: 0.3 })
})

it('forgets old refusals but never a grant', () => {
  const connection = connect()
  const loop = insertLoop(connection, 1)
  const { ledger, store } = connection
  ledger.changeLimits(
    'loop-1',
    'desktop',
    () => loop,
    () => store.updateLoop('loop-1', { config: { ...loop.config, caps: { maxIterations: 3 } } })
  )
  for (let count = 0; count < REFUSALS_KEPT + 5; count += 1) {
    ledger.recordRefusal('loop-1', { reason: 'cap-iterations' })
  }
  const events = ledger.events('loop-1')
  expect(events).toHaveLength(REFUSALS_KEPT + 1)
  expect(events.at(-1)).toEqual({
    at: 1000,
    kind: 'granted',
    by: 'desktop',
    detail: 'raised the iteration limit from 1 to 3'
  })
})

it('keeps what the row says was spent while no attempt was paid for', () => {
  const connection = connect()
  insertLoop(connection, 5)
  finishTurn(connection, 1, 0.1)
  connection.store.updateLoop('loop-1', { activeMs: 60_500, costUsd: 0.6 })
  connection.database.close()

  const next = connect()
  finishTurn(next, 2, 0.2)
  expect(next.store.getLoop('loop-1')).toMatchObject({ activeMs: 61_000, costUsd: 0.8 })
})

it('counts an unmeasured iteration from before the budget once', () => {
  const connection = connect()
  const loop = insertLoop(connection, 5)
  const { store, budgets, ledger } = connection
  const endUnmeasured = (attempt: number) =>
    store.insertIteration('loop-1', {
      n: 1,
      attempt,
      promptSent: 'go',
      startedAt: 1,
      endedAt: 1000,
      endReason: 'crashed'
    })
  const uncertain = () =>
    Object.values(budgets.read(loop).state.operations).filter(({ state }) => state === 'uncertain')
  endUnmeasured(0)
  ledger.adopt('loop-1')
  ledger.adopt('loop-1')
  expect(uncertain()).toHaveLength(1)
  endUnmeasured(1)
  ledger.adopt('loop-1')
  expect(uncertain()).toHaveLength(2)
})

it('can still read a budget whose limits were raised beyond what it can count', () => {
  const connection = connect()
  const { ledger, store } = connection
  const { config } = insertLoop(connection, 5)
  const loop = store.updateLoop('loop-1', { config: { ...config, caps: { maxCostUsd: 5 } } })
  const raised = ledger.changeLimits(
    'loop-1',
    'desktop',
    () => loop,
    () => store.updateLoop('loop-1', { config: { ...config, caps: { maxCostUsd: 1e12 } } })
  )
  finishTurn(connection, 1, 0.1)
  expect(connection.budgets.read(raised).state.allowances.loop?.limits.costMicros).toBe(
    Number.MAX_SAFE_INTEGER
  )
})
