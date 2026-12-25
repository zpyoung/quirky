import { afterEach, describe, expect, it } from 'vitest'
import { sessionReaderOf } from './loop-attempt-spending'
import { adaptiveLoop, budgetOf, countRows, scriptTurns } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness, type Harness } from './loop-driver.test-support'
import type { LoopAgentStatusRow } from './loop-driver-types'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'

afterEach(closeHarnessDatabases)

function payingLoop(config: Partial<LoopConfig> = {}) {
  return createHarness({
    paid: true,
    config: adaptiveLoop({ caps: { maxCostUsd: 5, maxIterations: 1 }, ...config }),
    tree: () => 'same'
  })
}

const WORKING: LoopAgentStatusRow = { state: 'working' }
const DIALOG: LoopAgentStatusRow = { state: 'waiting', interactivePrompt: 'Allow Bash?' }

/** Shows what the agent's pane reports at each moment. */
function showActivity(h: Harness, at: (now: number) => LoopAgentStatusRow | null): void {
  Object.assign(h.runtime, {
    getAgentStatusRowsForPane: () => {
      const row = at(h.state.clock)
      return row ? [row] : []
    }
  })
}

function loseHostMidSend(h: Harness): void {
  h.runtime.sendTerminalAgentPrompt.mockImplementationOnce(async (_handle, _prompt, options) => {
    await options.beforeWrite?.('pty')
    throw new Error('remote host went away')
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
    loseHostMidSend(h)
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

  it('retries a send the terminal refused as an attempt that cost nothing', async () => {
    const h = payingLoop()
    scriptTurns(h, [{ costUsd: 1 }])
    h.runtime.sendTerminalAgentPrompt.mockRejectedValueOnce(new Error('terminal_not_writable'))
    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.row()).toMatchObject({ state: 'completed', costUsd: 1 })
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { attempt: 0, disposition: 'crashed', cost: { micros: 0, quality: 'reported' } },
      { attempt: 1, cost: { micros: 1_000_000 } }
    ])
  })

  it("charges the agent's work on the user's own turn after a dialog as waiting", async () => {
    const h = payingLoop({
      caps: { maxActiveMinutes: 8, maxIterations: 1 },
      budget: { required: ['time'] }
    })
    const opened = h.state.clock
    const answered = opened + 60_000
    showActivity(h, (now) =>
      now === opened ? null : now < answered ? DIALOG : now < answered + 600_000 ? WORKING : null
    )
    h.runtime.sendTerminalAgentPrompt.mockRejectedValueOnce(new Error('agent_prompt_blocked'))
    await h.run()

    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
    expect(h.row().state).toBe('completed')
    expect(budgetOf(h).externalWaitMs).toBeGreaterThanOrEqual(660_000)
    expect(budgetOf(h).activeMs.spent).toBeLessThan(60_000)
  })

  it('does not know how long a turn ran whose prompt may have arrived', async () => {
    const h = payingLoop({ caps: { maxActiveMinutes: 8 }, budget: { required: ['time'] } })
    loseHostMidSend(h)
    await h.run()

    const { limit, remaining } = budgetOf(h).activeMs
    expect(limit).toBe(480_000)
    expect(remaining).toBeLessThan(120_000)
    expect(h.attempts.report(h.row()).attempts[0]?.time.activeMsUnknown).toBe(true)
  })

  it.each([
    ['is still working', WORKING],
    ['shows a dialog', DIALOG]
  ])('waits for an agent that %s before asking what its turn cost', async (_name, row) => {
    const h = payingLoop({ caps: { maxCostUsd: 5, maxIterations: 2 } })
    h.tools.readSession.mockReturnValue('session-0')
    loseHostMidSend(h)
    await h.run()
    expect(h.row().pauseReason).toBe('unverifiable')

    const idleAt = h.state.clock + 30_000
    showActivity(h, (now) => (now < idleAt ? row : null))
    h.tools.readSessionUsage.mockImplementation(async () => ({
      costUsd: h.state.clock < idleAt ? 0.2 : 0.5,
      totalTokens: 10
    }))
    scriptTurns(h, [{ costUsd: 1 }])
    h.store.updateLoop('loop-1', { state: 'running', pauseReason: null, pauseDetail: null })
    h.driver.resume()
    await h.driver.whenIdle()

    expect(h.prompts).toHaveLength(1)
    expect(h.row().state).toBe('completed')
    expect(h.attempts.report(h.row()).attempts[0]?.cost.micros).toBe(500_000)
  })
})
