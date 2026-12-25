import { afterEach, describe, expect, it } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { loopBudgetReport } from './loop-budget-accounting'
import { adaptiveLoop, budgetOf, scriptTurns, TESTS_PASS } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'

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

  it('gives up on a turn that ignores the interrupt, and calls its time unknown', async () => {
    const h = paidHarness({ caps, budget })
    h.steps.push(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
        })
    )
    await h.run()

    expect(h.row()).toMatchObject({ pauseReason: 'cap-time', pauseDetail: 'turn-did-not-stop' })
    expect(h.tools.runCheck).not.toHaveBeenCalled()
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { disposition: 'stopped', time: { activeMsUnknown: true }, actionTaken: 'paused: cap-time' }
    ])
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
      h.ledger.readLateUsage(h.row(), async () => ({ costUsd, isFinal }))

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
    ).toEqual(['released', 'uncertain'])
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

    const readSession = async () => ({ costUsd: 0.7, isFinal: true })
    expect(await h.ledger.readLateUsage(h.row(), readSession)).toBe(true)
    expect(await h.ledger.readLateUsage(h.row(), readSession)).toBe(false)
    expect(budgetOf(h)).toMatchObject({ costMicros: { spent: 700_000 }, assumedMicros: 0 })
    expect(h.row().costUsd).toBe(0.7)
  })
})
