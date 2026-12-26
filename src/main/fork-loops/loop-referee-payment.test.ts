import { afterEach, expect, it, vi } from 'vitest'
import type { ProgressInput, RefereeProvider } from '../../packages/plugin-sdk/referee'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { adaptiveLoop, budgetOf, countRows, scriptTurns } from './loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  type Harness
} from './loop-driver.test-support'
import { consultLoopReferee } from './loop-referee-call'

afterEach(closeHarnessDatabases)

function advisedLoop(
  provider: RefereeProvider | null,
  caps: LoopConfig['caps'],
  earlier?: Harness
): Harness {
  const h = createHarness({
    paid: true,
    ...(earlier ? { database: earlier.database } : {}),
    tree: () => 'same',
    checks: Array(5).fill(FAIL),
    config: adaptiveLoop({ caps, referee: { version: 1, mode: 'advise' } })
  })
  if (provider && h.deps.referee) {
    h.deps.referee.provider = provider
  }
  return h
}

const goOn = (input: ProgressInput) => ({
  version: 1,
  basis: {
    subject: input.subject,
    objective: input.objective,
    attempt: input.attempts.at(-1)?.attempt ?? null
  },
  action: 'continue',
  reason: 'example',
  evidence: [],
  confidence: 1,
  checkpoint: null,
  wake: null,
  issuedAt: input.at,
  expiresAt: input.at + 1000
})

function answering(costUsd: number | null) {
  return vi.fn<RefereeProvider>(async ({ input }) => ({ costUsd, recommendation: goOn(input) }))
}

function refereeCalls(h: Harness) {
  return Object.values(h.ledger.read(h.row()).state.operations).filter(
    ({ request }) => request.kind === 'referee'
  )
}

function advice(h: Harness) {
  return h.deps.referee?.records.list('loop-1').map(({ record }) => record) ?? []
}

it('charges a provider once, as an estimate that never touches the final check reserve', async () => {
  const provider = answering(0.02)
  const h = advisedLoop(provider, { maxIterations: 2, maxCostUsd: 2 })
  scriptTurns(h, [{ costUsd: 0.5 }, { costUsd: 0.5 }])
  await h.run()

  expect(provider).toHaveBeenCalledTimes(1)
  expect(provider.mock.calls[0]?.[0].maxUsd).toBe(0.25)
  expect(refereeCalls(h)).toMatchObject([
    {
      state: 'settled',
      request: { pool: 'work', round: null, boundKind: { costMicros: 'estimate' } }
    }
  ])
  expect(budgetOf(h).costMicros).toMatchObject({ spent: 1_020_000, held: 0 })
})

it('charges the time a provider takes once, and to no worker', async () => {
  const h: Harness = advisedLoop(
    async ({ input }) => {
      h.state.clock += 30_000
      return { costUsd: 0.02, recommendation: goOn(input) }
    },
    { maxIterations: 3, maxCostUsd: 2 }
  )
  scriptTurns(h, [{ costUsd: 0.1 }, { costUsd: 0.1 }, { costUsd: 0.1 }])
  await h.run()

  const calls = refereeCalls(h)
  expect(calls.map(({ activeMs }) => activeMs)).toEqual([30_000, 30_000])
  const workers = h.store.listIterations('loop-1').length * 1000
  expect(budgetOf(h).activeMs).toMatchObject({ spent: 60_000 + workers, held: 0 })
})

it.each([
  ['a pause', (h: Harness) => h.driver.requestPause(), 'paused'],
  ['a stop', (h: Harness) => h.driver.requestStop('now'), 'stopped']
])(
  'starts no call when %s comes while its question is put together',
  async (_name, halt, state) => {
    const provider = answering(0.02)
    const h = advisedLoop(provider, { maxIterations: 3, maxCostUsd: 2 })
    scriptTurns(h, [{ costUsd: 0.5 }])
    const recent = h.attempts.recent.bind(h.attempts)
    vi.spyOn(h.attempts, 'recent').mockImplementation((...args) => {
      // the end of an attempt reads them too, before anything is decided
      if (h.store.listIterations('loop-1').at(-1)?.endReason === 'settled') {
        halt(h)
      }
      return recent(...args)
    })
    await h.run()

    expect(h.row().state).toBe(state)
    expect(provider).not.toHaveBeenCalled()
    expect(refereeCalls(h)).toEqual([])
  }
)

it('refuses a call that the budget has nothing left for, and never makes it', async () => {
  const provider = answering(0.02)
  const h = advisedLoop(provider, { maxIterations: 5, maxCostUsd: 2 })
  scriptTurns(h, [{ costUsd: 0.5 }, { costUsd: 1.5 }])
  await h.run()
  expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-cost' })
  expect(provider).toHaveBeenCalledTimes(1)
  const { input } = provider.mock.calls[0]?.[0] ?? {}
  if (!input || !h.deps.meterFor) {
    throw new Error('the provider was never asked')
  }

  const consultation = await consultLoopReferee({
    input,
    provider,
    attempt: '2.1',
    meter: h.deps.meterFor({ loopId: 'loop-1', reason: 'advice' }),
    halt: new AbortController().signal,
    accrue: () => undefined,
    now: () => h.state.clock
  })
  expect(consultation).toMatchObject({
    recommendation: null,
    problem: 'allowance_spent',
    cost: { usd: 0 }
  })
  expect(provider).toHaveBeenCalledTimes(1)
  expect(refereeCalls(h)).toHaveLength(1)
  const refusals = h.database
    .connection()
    .prepare("SELECT detail FROM loop_budget_events WHERE kind = 'refused'")
    .all()
  expect(refusals).toContainEqual({ detail: 'refused a referee: limit-reached' })
})

it.each([
  ['a pause', (h: Harness) => h.driver.requestPause(), 'paused'],
  ['a stop', (h: Harness) => h.driver.requestStop('now'), 'stopped']
])('holds what advice may have cost when %s calls it off', async (_name, halt, state) => {
  let isCancelled = false
  const h: Harness = advisedLoop(
    ({ signal }) => {
      signal.addEventListener('abort', () => (isCancelled = true))
      halt(h)
      return new Promise(() => undefined)
    },
    { maxIterations: 3, maxCostUsd: 2 }
  )
  scriptTurns(h, [{ costUsd: 0.5 }])
  await h.run()

  expect(isCancelled).toBe(true)
  expect(h.row().state).toBe(state)
  expect(h.prompts).toHaveLength(1)
  expect(refereeCalls(h)).toMatchObject([{ state: 'uncertain' }])
  expect(budgetOf(h).costMicros).toMatchObject({ spent: 500_000, held: 250_000 })
})

it('holds the cost of advice whose price nobody reported', async () => {
  const h = advisedLoop(answering(null), { maxIterations: 2, maxCostUsd: 2 })
  scriptTurns(h, [{ costUsd: 0.5 }, { costUsd: 0.1 }])
  await h.run()
  expect(refereeCalls(h)).toMatchObject([{ state: 'uncertain' }])
  expect(budgetOf(h).costMicros).toMatchObject({ spent: 600_000, held: 250_000 })
})

it('still holds a call that a crash of the host cut short', async () => {
  let isAsked: () => void = () => undefined
  const asked = new Promise<void>((resolve) => (isAsked = resolve))
  const first = advisedLoop(
    () => {
      isAsked()
      return new Promise(() => undefined)
    },
    { maxIterations: 2, maxCostUsd: 2 }
  )
  scriptTurns(first, [{ costUsd: 0.5 }])
  first.driver.start()
  await asked

  const next = advisedLoop(answering(0.02), {}, first)
  next.ledger.recover('loop-1')
  expect(refereeCalls(next)).toMatchObject([{ state: 'uncertain' }])
  expect(budgetOf(next).costMicros).toMatchObject({ spent: 500_000, held: 250_000 })
  await first.driver.shutdown()
})

it('pays nothing and stores no row without a provider', async () => {
  const h = advisedLoop(null, { maxIterations: 2, maxCostUsd: 2 })
  scriptTurns(h, [{ costUsd: 0.5 }, { costUsd: 0.1 }])
  await h.run()
  expect(advice(h)).toMatchObject([{ source: 'rules' }])
  expect(refereeCalls(h)).toEqual([])
  expect(countRows(h, 'loop_budget_operations')).toEqual({ count: 4 })
})
