import { afterEach, describe, expect, it } from 'vitest'
import { sessionReaderOf } from './loop-attempt-spending'
import { adaptiveLoop, budgetOf, countRows, scriptTurns } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

function payingLoop() {
  return createHarness({
    paid: true,
    config: adaptiveLoop({ caps: { maxCostUsd: 5, maxIterations: 1 } }),
    tree: () => 'same'
  })
}

describe('the budget of a prompt that was not sent normally', () => {
  it('holds nothing and leaves no trace of the tries an open dialog refused', async () => {
    const h = payingLoop()
    scriptTurns(h, [{ costUsd: 1 }])
    for (let refused = 0; refused < 4; refused += 1) {
      h.runtime.sendTerminalAgentPrompt.mockImplementationOnce(async () => {
        expect(budgetOf(h).iterations.used).toBe(1)
        throw new Error('agent_prompt_blocked')
      })
    }
    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(countRows(h, "loop_budget_operations WHERE op_id LIKE '%:worker:%'")).toEqual({
      count: 1
    })
    expect(h.row()).toMatchObject({ iterationsCompleted: 1, costUsd: 1 })
  })

  it('charges a prompt that may have arrived once its session can be read', async () => {
    const h = payingLoop()
    scriptTurns(h, [])
    h.tools.readSession.mockReturnValue('session-0')
    h.runtime.sendTerminalAgentPrompt.mockImplementationOnce(async (_handle, _prompt, options) => {
      await options.beforeWrite?.('pty')
      throw new Error('remote host went away')
    })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'unverifiable', costUsd: null })
    expect(budgetOf(h)).toMatchObject({
      costMicros: { spent: null, remaining: null, remainingIsUpperBound: true },
      concurrency: { used: 0 }
    })

    h.tools.readSessionUsage.mockResolvedValue({ costUsd: 0.5, totalTokens: 10 })
    await h.ledger.readLateUsage(h.row(), sessionReaderOf(h.deps))
    expect(h.row().costUsd).toBe(0.5)
  })
})
