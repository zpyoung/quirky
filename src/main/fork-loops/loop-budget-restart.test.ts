import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionReaderOf } from './loop-attempt-spending'
import { adaptiveLoop, budgetOf, scriptTurns } from './loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'
import { LoopService } from './loop-service'

afterEach(() => {
  vi.restoreAllMocks()
  closeHarnessDatabases()
})

/** The loop's host after a restart, on the same database. */
function nextLaunch(h: Harness): LoopService {
  return new LoopService({
    store: h.store,
    runtime: h.runtime,
    driverDeps: h.deps,
    notify: vi.fn(),
    now: () => h.state.clock
  })
}

function runningTurn(options: Partial<Parameters<typeof createHarness>[0]> = {}): Harness {
  const h = createHarness({
    paid: true,
    config: adaptiveLoop(),
    tree: () => 'same',
    ...options
  })
  h.steps.push(
    ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
      })
  )
  return h
}

async function startTurn(h: Harness): Promise<void> {
  h.driver.start()
  await vi.waitFor(() => expect(h.observeIteration).toHaveBeenCalled())
}

describe('a budget across restarts', () => {
  it.each([
    ['died', 'git'],
    ['died', 'folder'],
    ['shut down', 'git']
  ] as const)(
    'keeps the open attempt unmeasured and frees its slot after the host %s in a %s workspace',
    async (how, workspace) => {
      const h = runningTurn({ workspace })
      h.tools.runCheck.mockImplementation(async () => (h.prompts.length > 1 ? PASS : FAIL))
      await startTurn(h)
      if (how === 'shut down') {
        await h.driver.shutdown()
      }
      const service = nextLaunch(h)
      service.start()

      expect(service.get('loop-1')).toMatchObject({
        state: 'paused',
        pauseReason: 'interrupted-by-restart',
        budget: {
          concurrency: { used: 0 },
          iterations: { used: 1 },
          counts: { unavailable: 1 }
        }
      })
      expect(h.attempts.report(h.row()).attempts).toMatchObject([
        { n: 1, attempt: 0, disposition: 'interrupted', cost: { micros: null } }
      ])
      expect(h.prompts).toHaveLength(1)

      await service.resume('loop-1')
      await vi.waitFor(() => expect(h.row().state).toBe('completed'))
      expect(h.prompts).toHaveLength(2)
      expect(budgetOf(h).iterations.used).toBe(1)
      expect(h.attempts.report(h.row()).attempts.map(({ n, attempt }) => [n, attempt])).toEqual([
        [1, 0],
        [1, 1]
      ])
    }
  )

  // the harness clock would otherwise run on and end the turn of the host that is gone
  function turnWithRequiredTime() {
    const h = runningTurn({
      config: adaptiveLoop({ caps: { maxActiveMinutes: 60 }, budget: { required: ['time'] } })
    })
    h.deps.sleep = (_ms, signal) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve()))
    return h
  }

  it.each(['died', 'shut down'] as const)(
    'asks how long a turn took after the host %s, when a required time limit has nothing else left',
    async (how) => {
      const h = turnWithRequiredTime()
      await startTurn(h)
      if (how === 'shut down') {
        await h.driver.shutdown()
      }
      const service = nextLaunch(h)
      service.start()
      await service.resume('loop-1')
      await vi.waitFor(() => expect(h.row().pauseReason).toBe('ask-before-next'))

      expect(h.row().pauseDetail).toBe('usage-unmeasured')
      expect(h.prompts).toHaveLength(1)
      const [unmeasured] = budgetOf(h).unmeasured
      expect(unmeasured).toMatchObject({ kind: 'worker', n: 1, attempt: 0 })
      const accept = (assumedActiveMs: number) =>
        h.ledger.acceptUnmeasured('loop-1', {
          opId: unmeasured?.operationId ?? '',
          assumedMicros: null,
          assumedActiveMs,
          by: 'desktop'
        })
      expect(accept(60_000)).toBe('time-required')
      expect(accept(60 * 60_000)).toBe('accepted')
      expect(budgetOf(h)).toMatchObject({ unmeasured: [], activeMs: { remaining: 0 } })
    }
  )

  it('keeps the time of a turn that had ended when the host shut down during its checks', async () => {
    const h = turnWithRequiredTime()
    h.steps.length = 0
    h.tools.runCheck.mockImplementation(async () => {
      if (h.prompts.length > 0) {
        void h.driver.shutdown()
      }
      return FAIL
    })
    await h.run()
    nextLaunch(h).start()

    expect(h.prompts).toHaveLength(1)
    expect(budgetOf(h).activeMs).toMatchObject({ spent: 1000, held: 0 })
    expect(h.attempts.report(h.row()).attempts[0]?.time.activeMsUnknown).toBeUndefined()
  })

  it('does not invent a time for a turn no one saw end', async () => {
    const h = runningTurn()
    await startTurn(h)
    nextLaunch(h).start()
    expect(h.attempts.report(h.row()).attempts[0]?.time).toMatchObject({
      activeMs: 0,
      activeMsUnknown: true
    })
  })

  it('leaves no held slot when the driver itself fails', async () => {
    const h = createHarness({ paid: true, config: adaptiveLoop(), tree: () => 'same' })
    h.observeIteration.mockRejectedValueOnce(new Error('observer broke'))
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'crashed' })
    expect(budgetOf(h).concurrency.used).toBe(0)
    expect(h.store.listIterations('loop-1')).toMatchObject([{ endReason: 'interrupted' }])
    expect(h.attempts.report(h.row()).attempts).toMatchObject([{ disposition: 'interrupted' }])
  })

  it('ends an attempt once when its ending could not be stored', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = createHarness({ paid: true, config: adaptiveLoop(), tree: () => 'same' })
    scriptTurns(h, [{ costUsd: 0.3 }])
    vi.spyOn(h.attempts, 'recordEnding').mockImplementationOnce(() => {
      throw new Error('database is busy')
    })
    await h.run()

    expect(h.row()).toMatchObject({ pauseReason: 'crashed', pauseDetail: 'database is busy' })
    expect(budgetOf(h).concurrency.used).toBe(0)
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { disposition: 'interrupted', cost: { micros: null } }
    ])
    await h.ledger.readLateUsage(h.row(), async () => ({
      costUsd: 0.3,
      isFinal: true,
      isPartial: false
    }))
    expect(h.row().costUsd).toBe(0.3)
  })

  it.each(['git', 'folder'] as const)(
    'pauses in a %s workspace although nothing can be stored, and lets go of the slot on resume',
    async (workspace) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const h = createHarness({
        paid: true,
        config: adaptiveLoop(),
        tree: () => 'same',
        workspace,
        loop: { state: 'paused', pauseReason: 'user' }
      })
      h.tools.runCheck.mockImplementation(async () => (h.prompts.length > 1 ? PASS : FAIL))
      const settle = vi.spyOn(h.ledger, 'settleWorker').mockImplementation(() => {
        throw new Error('database is busy')
      })
      const service = nextLaunch(h)
      await service.resume('loop-1')
      await vi.waitFor(() => expect(h.row().pauseReason).toBe('crashed'))
      expect(budgetOf(h).concurrency.used).toBe(1)

      settle.mockRestore()
      await service.resume('loop-1')
      await vi.waitFor(() => expect(h.row().state).toBe('completed'))
      expect(h.store.listIterations('loop-1').map(({ endReason }) => endReason)).toEqual([
        'interrupted',
        'settled'
      ])
    }
  )

  it('does not call a turn free that was sent before the loop had a budget', () => {
    const h = createHarness({ paid: true, config: adaptiveLoop() })
    h.store.insertIteration('loop-1', { n: 1, attempt: 0, promptSent: 'go', startedAt: 1 })
    nextLaunch(h).start()
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { cost: { micros: null, quality: 'unavailable' }, time: { activeMsUnknown: true } }
    ])
  })

  it('charges usage read after a stop once, and starts nothing', async () => {
    const h = createHarness({ paid: true, config: adaptiveLoop(), tree: () => 'same' })
    h.tools.readSession.mockReturnValue('session-0')
    h.steps.push(() => {
      h.driver.requestStop('now')
      return { kind: 'aborted' }
    })
    await h.run()
    expect(h.row()).toMatchObject({ state: 'stopped', costUsd: null })

    h.tools.readSessionUsage.mockResolvedValue({ costUsd: 0.5, totalTokens: 10 })
    const read = () => h.ledger.readLateUsage(h.row(), sessionReaderOf(h.deps))
    expect(await read()).toBe(true)
    expect(await read()).toBe(false)
    expect(h.row()).toMatchObject({ state: 'stopped', costUsd: 0.5 })
    expect(h.prompts).toHaveLength(1)
  })

  it.each(['dispatched', 'uncertain'])(
    'still pauses and stops a loop whose %s work can no longer be read',
    async (state) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const h = runningTurn()
      await startTurn(h)
      h.database
        .connection()
        .prepare("UPDATE loop_budget_operations SET record_json = '{}', state = ?")
        .run(state)
      h.database
        .connection()
        .exec(`UPDATE loop_budget_allowances SET allowance_json = '{"state":"open"}'`)

      const service = nextLaunch(h)
      const [loop] = service.list()
      expect(loop).toMatchObject({ state: 'paused', pauseReason: 'interrupted-by-restart' })
      expect(loop?.budget).toBeUndefined()
      expect(await service.stop('loop-1', 'now')).toMatchObject({ state: 'stopped' })
    }
  )
})
