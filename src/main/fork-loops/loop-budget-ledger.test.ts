import { afterEach, describe, expect, it, vi } from 'vitest'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { createAdaptiveIterationDetails } from './adaptive-iteration-details'
import { loopBudgetReport } from './loop-budget-accounting'
import { adaptiveLoop, budgetOf, scriptTurns, TESTS_PASS } from './loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'
import { LoopService } from './loop-service'

afterEach(closeHarnessDatabases)

function paidHarness(
  config: Partial<LoopConfig>,
  options: Partial<Parameters<typeof createHarness>[0]> = {}
) {
  return createHarness({
    paid: true,
    config: adaptiveLoop(config),
    tree: () => 'same',
    checks: [FAIL, FAIL, FAIL, FAIL],
    ...options
  })
}

function serviceOf(h: Harness): LoopService {
  return new LoopService({
    store: h.store,
    runtime: h.runtime,
    driverDeps: h.deps,
    notify: vi.fn(),
    now: () => h.state.clock
  })
}

describe('limits of an adaptive loop', () => {
  it.each([
    ['iterations', { maxIterations: 2 }, 'cap-iterations', 2],
    ['cost', { maxCostUsd: 1 }, 'cap-cost', 2],
    ['time', { maxActiveMinutes: 3 }, 'cap-time', 2]
  ] as const)('pauses at its %s limit and never completes', async (_name, caps, reason, turns) => {
    const h = paidHarness({ caps })
    scriptTurns(
      h,
      Array.from({ length: 4 }, () => ({ ms: 60_000, costUsd: 0.6 }))
    )
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: reason })
    expect(h.prompts).toHaveLength(turns)
    expect(budgetOf(h).concurrency.used).toBe(0)
  })

  it('still checks the last work after a turn overran the time limit', async () => {
    const h = paidHarness({ caps: { maxActiveMinutes: 1 } }, { checks: [FAIL] })
    scriptTurns(h, [{ ms: 70_000 }])
    await h.run()

    expect(h.tools.runCheck).toHaveBeenCalledTimes(1)
    expect(h.prompts).toHaveLength(1)
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-time' })
    expect(budgetOf(h).activeMs).toMatchObject({ spent: 71_000, limit: 60_000, remaining: 0 })
  })

  it('accepts work whose final check passes although the budget is gone', async () => {
    const h = paidHarness({ caps: { maxActiveMinutes: 1 } }, { checks: [PASS] })
    scriptTurns(h, [{ ms: 70_000 }])
    await h.run()
    expect(h.row().state).toBe('completed')
  })

  it('shows pacing as waiting and does not charge it', async () => {
    const h = paidHarness({
      caps: { maxIterations: 2, maxActiveMinutes: 5 },
      pacing: { kind: 'interval', minutes: 10, anchor: 'from-end' }
    })
    await h.run()

    expect(h.prompts).toHaveLength(2)
    const { activeMs, externalWaitMs } = budgetOf(h)
    expect(activeMs.spent).toBe(2000)
    expect(externalWaitMs).toBeGreaterThanOrEqual(9 * 60_000)
    expect(h.row().activeMs).toBe(2000)
  })

  it('counts a sample taken beside an open dialog as work, and not as waiting too', async () => {
    const h = paidHarness({
      caps: { maxActiveMinutes: 60 },
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'maintain',
          metric: { command: 'bench', timeoutSeconds: 600, unit: 'ms' },
          healthy: { max: 200 },
          sampleEveryMinutes: 10,
          recovery: { consecutiveSamples: 1 }
        }
      }
    })
    h.deps.pollMs = 60_000
    const startedAt = h.state.clock
    let sampledBesideDialog = 0
    h.tools.runCheck.mockImplementation(async () => {
      h.state.clock += 300_000
      if (h.row().state === 'needs-you') {
        sampledBesideDialog += 1
        h.driver.requestStop('after-iteration')
      }
      return { ...PASS, stdoutTail: '900\n' }
    })
    Object.assign(h.runtime, {
      getAgentStatusRowsForPane: () =>
        h.tools.runCheck.mock.calls.length < 2
          ? []
          : [{ state: 'waiting', interactivePrompt: 'Allow Bash?' }]
    })
    await h.run()

    expect(sampledBesideDialog).toBe(1)
    const { activeMs, externalWaitMs } = budgetOf(h)
    expect(activeMs.spent).toBe(3 * 300_000)
    expect(externalWaitMs).toBeGreaterThan(0)
    expect(externalWaitMs + 3 * 300_000).toBeLessThanOrEqual(h.state.clock - startedAt)
  })
})

describe('a required time limit', () => {
  const caps = { maxActiveMinutes: 10 }
  const budget: LoopConfig['budget'] = { required: ['time'] }

  it('interrupts the turn, runs the final checks and pauses', async () => {
    const h = paidHarness({ caps, budget })
    h.steps.push(
      () =>
        new Promise((resolve) => {
          h.runtime.sendTerminal.mockImplementationOnce(async () => {
            resolve({ kind: 'settled', settledAt: h.state.clock })
            return {}
          })
        })
    )
    await h.run()

    expect(h.runtime.sendTerminal).toHaveBeenCalledTimes(1)
    expect(h.tools.runCheck).toHaveBeenCalledTimes(1)
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-time' })
    expect(budgetOf(h).activeMs.spent).toBeLessThan(10 * 60_000)
    expect(budgetOf(h).enforcement).toContainEqual({ limit: 'time', when: 'in-flight' })
  })

  function turnThatIgnoresInterrupt() {
    const h = paidHarness({ caps, budget })
    h.steps.push(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
        })
    )
    return h
  }

  it('ends the agent process of a turn that ignores the interrupt', async () => {
    const h = turnThatIgnoresInterrupt()
    await h.run()

    expect(h.runtime.closeTerminalTab.mock.calls).toEqual([['term-0']])
    expect(h.row()).toMatchObject({ pauseReason: 'cap-time', pauseDetail: 'turn-stopped-at-limit' })
    const { activeMs, concurrency } = budgetOf(h)
    expect(activeMs.spent).toBeGreaterThan(8 * 60_000)
    expect(activeMs.spent).toBeLessThanOrEqual(10 * 60_000)
    expect(concurrency.used).toBe(0)
    const [attempt] = h.attempts.report(h.row()).attempts
    expect(attempt).toMatchObject({ disposition: 'stopped', actionTaken: 'paused: cap-time' })
    expect(attempt?.time.activeMsUnknown).toBeUndefined()
  })

  it('sends no prompt once a slow agent start has used the time up', async () => {
    const h = paidHarness({ caps: { maxActiveMinutes: 3 }, budget })
    Object.assign(h.runtime, {
      waitForTerminal: async (_handle: string, { timeoutMs }: { timeoutMs: number }) => {
        h.state.clock += timeoutMs
        throw new Error('timeout')
      }
    })
    h.driver.start({ paneJustLaunched: true })
    await h.driver.whenIdle()

    expect(h.prompts).toEqual([])
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
    expect(h.row()).toMatchObject({ pauseReason: 'cap-time', pauseDetail: null })
    const { activeMs, concurrency } = budgetOf(h)
    expect(activeMs.spent).toBeGreaterThan(60_000)
    expect(activeMs.spent).toBeLessThan(100_000)
    expect(concurrency.used).toBe(0)
  })

  it('stops as asked when the turn also has to be ended at the limit', async () => {
    const h = turnThatIgnoresInterrupt()
    h.runtime.sendTerminalAgentPrompt.mockImplementationOnce(async (_handle, _prompt, options) => {
      await options.beforeWrite?.('pty')
      h.driver.requestStop('after-iteration')
      return {}
    })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'stopped', pauseReason: null })
    expect(h.notifications).toEqual([])
    expect(budgetOf(h).concurrency.used).toBe(0)
  })

  it('keeps holding a turn whose agent may still be running, and asks about it on resume', async () => {
    const h = turnThatIgnoresInterrupt()
    h.runtime.closeTerminalTab.mockRejectedValue(new Error('the host did not answer'))
    await h.run()

    expect(h.row()).toMatchObject({ pauseReason: 'cap-time', pauseDetail: 'turn-did-not-stop' })
    expect(h.notifications).toEqual([
      { event: 'cap-reached', detail: expect.stringContaining('Check its terminal') }
    ])
    expect(budgetOf(h).concurrency.used).toBe(1)
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { disposition: 'stopped', time: { activeMsUnknown: true }, actionTaken: 'paused: cap-time' }
    ])

    const service = serviceOf(h)
    await service.resume('loop-1')
    await vi.waitFor(() =>
      expect(h.row()).toMatchObject({
        pauseReason: 'ask-before-next',
        pauseDetail: 'usage-unmeasured'
      })
    )
    expect(h.prompts).toHaveLength(1)
    expect(budgetOf(h)).toMatchObject({
      concurrency: { used: 0 },
      unmeasured: [{ kind: 'worker', n: 1, attempt: 0 }]
    })
  })

  it('lets go of a turn that would not stop once the loop is stopped', async () => {
    const h = turnThatIgnoresInterrupt()
    h.runtime.closeTerminalTab.mockRejectedValue(new Error('the host did not answer'))
    await h.run()
    await serviceOf(h).stop('loop-1', 'now')
    expect(h.row().state).toBe('stopped')
    expect(budgetOf(h)).toMatchObject({ concurrency: { used: 0 }, counts: { unavailable: 1 } })
  })
})

describe('what the budget rules advise', () => {
  it('is stored beside what the loop then did, not instead of it', async () => {
    const h = paidHarness({ caps: { maxIterations: 2 }, race: raceOf(2) }, { checks: [FAIL, PASS] })
    await h.run()

    const details = createAdaptiveIterationDetails({ store: h.store, judgments: () => new Map() })
    const [first, second] = [...details(h.row()).values()]
    expect(first).toMatchObject({
      recommendation: { rule: 'B3', granted: true },
      decision: { explanation: { outcome: 'iterating' } }
    })
    expect(second).toMatchObject({
      recommendation: { rule: 'B1', granted: false },
      decision: { explanation: { outcome: 'succeeded' } }
    })
    // an older build parses the basis strictly, and one row it can't read hides every loop
    const rows = h.database.connection().prepare('SELECT basis_json FROM objective_decisions').all()
    expect(JSON.stringify(rows)).not.toMatch(/allocation|approaches/)
  })
})

describe('what an adaptive loop is charged for', () => {
  it('charges the worker and the evaluator, and says why the work was funded', async () => {
    const h = paidHarness({
      adaptive: {
        ...TESTS_PASS,
        objective: {
          kind: 'complete',
          signals: [
            {
              id: 'quality',
              label: 'Reads well',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'evaluator', condition: 'the parser handles comments' }
            }
          ]
        }
      }
    })
    h.tools.evaluate.mockImplementation(async ({ grant }) => {
      grant?.report({ costUsd: 0.02, quality: 'estimated' })
      return { verdict: 'met', reason: 'ok' }
    })
    scriptTurns(h, [{ costUsd: 0.1 }])
    await h.run()

    expect(h.row()).toMatchObject({ state: 'completed', costUsd: 0.12 })
    const loop = h.row()
    const report = loopBudgetReport(loop, h.ledger.read(loop), h.ledger.events(loop.id))
    expect(report.operations).toMatchObject([
      { kind: 'evaluator', state: 'settled', costMicros: 20_000, n: 1 },
      {
        kind: 'worker',
        state: 'settled',
        costMicros: 100_000,
        explanation: expect.stringContaining('Initial diagnosis')
      }
    ])
    expect(h.tools.evaluate.mock.calls[0]?.[0].grant?.maxCostUsd).toBe(0.25)
  })

  it('charges a crashed attempt and its retry apart, as one iteration', async () => {
    const h = paidHarness({}, { checks: [PASS] })
    scriptTurns(h, [{ costUsd: 0.3, ending: { kind: 'crashed', exitCode: 1 } }, { costUsd: 0.5 }])
    await h.run()

    expect(h.row()).toMatchObject({ state: 'completed', costUsd: 0.8, iterationsCompleted: 1 })
    expect(budgetOf(h).iterations.used).toBe(1)
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { n: 1, attempt: 0, cost: { micros: 300_000 }, actionTaken: 'retried after a crash' },
      { n: 1, attempt: 1, cost: { micros: 500_000 }, actionTaken: 'completed the loop' }
    ])
  })

  it('charges usage the scan had not seen when the turn was settled', async () => {
    const h = paidHarness({ caps: { maxIterations: 1 } })
    h.tools.readSession.mockReturnValue('session-0')
    scriptTurns(h, [{ costUsd: 0.3 }])
    await h.run()
    const read = (costUsd: number, isFinal: boolean) =>
      h.ledger.readLateUsage(h.row(), async () => ({ costUsd, isFinal, isPartial: false }))

    expect(await read(0.2, true)).toBe(false)
    expect(await read(0.5, false)).toBe(false)
    expect(h.row().costUsd).toBe(0.3)
    expect(await read(0.5, true)).toBe(true)
    expect(h.row().costUsd).toBe(0.5)
    expect(budgetOf(h).quality).toBe('estimated')
  })

  it('gives the hold back when the user typed before the prompt was written', async () => {
    const h = paidHarness({}, { checks: [PASS] })
    h.userInputSince.mockReturnValueOnce(true)
    await h.run()

    expect(h.prompts).toHaveLength(1)
    const loop = h.row()
    const { operations } = h.ledger.read(loop).state
    expect(
      Object.values(operations).flatMap(({ request, state }) =>
        request.kind === 'worker' ? [state] : []
      )
    ).toEqual(['uncertain'])
    expect(budgetOf(h).iterations.used).toBe(1)
  })
})

describe('usage nobody could measure', () => {
  function unmeasuredHarness() {
    const h = paidHarness({ caps: { maxCostUsd: 5 } })
    h.tools.readSession.mockReturnValue('session-0')
    return h
  }

  it('stops a loop with a cost cap instead of counting as free', async () => {
    const h = unmeasuredHarness()
    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.row()).toMatchObject({
      pauseReason: 'ask-before-next',
      pauseDetail: 'usage-unmeasured',
      costUsd: null
    })
    expect(h.notifications).toEqual([
      { event: 'paused', detail: expect.stringContaining('Say what to count') }
    ])
    expect(budgetOf(h)).toMatchObject({
      costMicros: { spent: null, remaining: null },
      unmeasured: [{ kind: 'worker', n: 1, attempt: 0 }]
    })
  })

  it('asks for an amount once a cap is added to work accepted as unknown', async () => {
    const h = paidHarness({ caps: { maxIterations: 1 } })
    h.tools.readSession.mockReturnValue('session-0')
    await h.run()
    const [opId = ''] = h.attempts.report(h.row()).attempts[0]?.cost.operationIds ?? []
    const accept = (assumedMicros: number | null) =>
      h.ledger.acceptUnmeasured('loop-1', {
        opId,
        assumedMicros,
        assumedActiveMs: null,
        by: 'desktop'
      })
    expect(accept(null)).toBe('accepted')
    expect(budgetOf(h).unmeasured).toEqual([])

    h.store.updateLoop('loop-1', { config: { ...h.row().config, caps: { maxCostUsd: 5 } } })
    expect(budgetOf(h)).toMatchObject({
      costMicros: { remaining: null },
      unmeasured: [{ operationId: opId }]
    })
    expect(accept(400_000)).toBe('accepted')
    expect(budgetOf(h)).toMatchObject({ costMicros: { remaining: 4_600_000 }, unmeasured: [] })
  })

  it('does not file an accepted amount under a cent as free', async () => {
    const h = unmeasuredHarness()
    await h.run()
    const opId = budgetOf(h).unmeasured[0]?.operationId ?? ''
    const usage = { opId, assumedMicros: 4000, assumedActiveMs: null, by: 'desktop' as const }
    expect(h.ledger.acceptUnmeasured('loop-1', usage)).toBe('accepted')
    expect(h.ledger.events('loop-1').map(({ detail }) => detail)).toContain(
      'accepted unmeasured usage as $0.004'
    )
  })

  it('counts the accepted amount without raising the cap, until a real reading replaces it', async () => {
    const h = unmeasuredHarness()
    await h.run()
    const opId = budgetOf(h).unmeasured[0]?.operationId ?? ''
    const accept = (assumedMicros: number | null) =>
      h.ledger.acceptUnmeasured('loop-1', {
        opId,
        assumedMicros,
        assumedActiveMs: null,
        by: 'desktop'
      })
    expect(accept(null)).toBe('cost-required')
    expect(accept(400_000)).toBe('accepted')
    expect(budgetOf(h)).toMatchObject({
      costMicros: { spent: 400_000, limit: 5_000_000, remaining: 4_600_000 },
      assumedMicros: 400_000,
      unmeasured: []
    })

    const readSession = async () => ({ costUsd: 0.7, isFinal: true, isPartial: false })
    expect(await h.ledger.readLateUsage(h.row(), readSession)).toBe(true)
    expect(await h.ledger.readLateUsage(h.row(), readSession)).toBe(false)
    expect(budgetOf(h)).toMatchObject({ costMicros: { spent: 700_000 }, assumedMicros: 0 })
    expect(h.row().costUsd).toBe(0.7)
  })

  describe('when the next turn starts from the same total', () => {
    async function afterFlatTurn(caps: LoopConfig['caps'], assumedMicros: number | null) {
      const h = paidHarness({ caps })
      h.tools.readSession.mockReturnValue('session-0')
      scriptTurns(h, [{ costUsd: 1 }, { costUsd: 0 }])
      await h.run()
      const operations = () => Object.values(h.ledger.read(h.row()).state.operations)
      const flat = operations().find(({ request }) => request.opId.includes(':i2:'))
      const opId = flat?.request.opId ?? ''
      expect(flat?.state).toBe('uncertain')
      expect(
        h.ledger.acceptUnmeasured('loop-1', {
          opId,
          assumedMicros,
          assumedActiveMs: null,
          by: 'desktop'
        })
      ).toBe('accepted')
      h.store.updateLoop('loop-1', { config: { ...h.row().config, caps: { maxCostUsd: 5 } } })
      const reserved = h.ledger.reserveWorker('loop-1', {
        n: 3,
        attempt: 0,
        isRetry: false,
        attempts: [],
        noProgress: false
      })
      if (reserved.ok) {
        h.ledger.dispatch('loop-1', reserved.opId)
        h.ledger.bindSession('loop-1', reserved.opId, {
          sourceKey: 'claude:session-0',
          baseline: { costUsd: 1, isPartial: false }
        })
      }
      return { h, opId, reserved }
    }

    it('keeps the amount a person accepted for the turn before', async () => {
      const { h, opId } = await afterFlatTurn({ maxCostUsd: 5, maxIterations: 2 }, 3_900_000)
      expect(h.ledger.read(h.row()).state.operations[opId]?.assumed?.costMicros).toBe(3_900_000)
      expect(budgetOf(h)).toMatchObject({
        costMicros: { spent: 4_900_000, limit: 5_000_000 },
        assumedMicros: 3_900_000
      })
    })

    it('never turns an unmeasured turn into a free one', async () => {
      const h = paidHarness({ caps: { maxIterations: 3 } })
      h.tools.readSession.mockReturnValue('session-0')
      scriptTurns(h, [{ costUsd: 1 }, { costUsd: 0 }, { costUsd: 0.5 }])
      await h.run()
      expect(h.attempts.report(h.row()).attempts.map(({ cost }) => cost)).toMatchObject([
        { micros: 1_000_000 },
        { micros: null, quality: 'unavailable' },
        { micros: 500_000 }
      ])
    })
  })

  it('counts a session total that leaves out an unpriced model as a part', async () => {
    const h = unmeasuredHarness()
    h.steps.push(() => {
      h.tools.readUsage.mockResolvedValue({
        providerSessionId: 'session-0',
        costUsd: 1,
        totalTokens: 0,
        wholeSession: { costUsd: 1.2, isPartial: true }
      })
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.run()

    expect(h.row()).toMatchObject({
      pauseReason: 'ask-before-next',
      pauseDetail: 'usage-unmeasured'
    })
    expect(budgetOf(h)).toMatchObject({
      quality: 'partial',
      costMicros: { spent: 1_200_000, remaining: null },
      unmeasured: [{ n: 1 }]
    })
    const readAgain = async () => ({ costUsd: 1.2, isPartial: true, isFinal: true })
    expect(await h.ledger.readLateUsage(h.row(), readAgain)).toBe(false)
    expect(budgetOf(h).unmeasured).toHaveLength(1)
  })
})
