import { afterEach, describe, expect, it } from 'vitest'
import { replaceAgent } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { sessionReaderOf } from './loop-attempt-spending'
import { adaptiveLoop, budgetOf, scriptTurns } from './loop-budget.test-support'
import { LoopDriverPayment } from './loop-driver-payment'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  type Harness
} from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

function loopWithPool(maxIterations: number): Harness {
  return createHarness({
    paid: true,
    tree: () => 'same',
    config: adaptiveLoop({ agents: TWO_AGENTS, caps: { maxIterations } }),
    checks: Array(maxIterations).fill(FAIL)
  })
}

/** Every agent whose session file the driver looked for. */
function agentsRead(h: Harness): unknown[] {
  const calls: unknown[][] = h.tools.readUsage.mock.calls
  return [...new Set(calls.map((call) => call[2]))]
}

describe('what each agent of a loop has used', () => {
  it('is read from the session of the agent that works', async () => {
    const h = loopWithPool(1)
    await replaceAgent(h)
    scriptTurns(h, [{ ms: 1000, costUsd: 0.25 }])
    await h.run()
    expect(agentsRead(h)).toEqual(['codex'])
    expect(Object.keys(h.ledger.read(h.row()).state.sources)).toEqual(['codex:session-1'])
    expect(budgetOf(h).costMicros.spent).toBe(250_000)
  })

  it('is still read for an agent that was replaced, while the next one works', async () => {
    const h = loopWithPool(1)
    h.tools.readSession.mockReturnValue('session-0')
    h.steps.push(() => ({ kind: 'settled', settledAt: h.state.clock }))
    await h.run()
    expect(h.row().costUsd).toBeNull()

    await replaceAgent(h)
    const runtime = {
      ...h.runtime,
      getAgentStatusRowsForPane: () => [{ paneKey: 'tab-1:leaf-1', state: 'working' as const }]
    }
    h.tools.readSessionUsage.mockResolvedValue({ costUsd: 0.5, totalTokens: 10 })
    await h.ledger.readLateUsage(h.row(), sessionReaderOf({ ...h.deps, runtime }))
    expect(h.tools.readSessionUsage).toHaveBeenCalledWith('session-0', 'wt-1', 'claude')
    // nothing can add to it any more, so the turn is settled
    expect(h.ledger.read(h.row()).state.sources['claude:session-0']).toMatchObject({
      highWaterMicros: 500_000
    })
    const [work] = Object.values(h.ledger.read(h.row()).state.operations)
    expect(Object.values(work?.readings ?? {})).toMatchObject([{ final: true }])
  })
  it('is read from that session too when its turn ends in a crash', async () => {
    const h = loopWithPool(1)
    await replaceAgent(h)
    h.deps.sleep = async () => undefined
    const crash = { ending: { kind: 'crashed' as const, exitCode: 1 } }
    scriptTurns(h, [crash, crash, crash])
    await h.run()
    expect(h.tools.readUsage.mock.calls.length).toBeGreaterThan(1)
    expect(agentsRead(h)).toEqual(['codex'])
  })

  it('is looked for once more when the change is done, and not again after that', async () => {
    const h = loopWithPool(1)
    h.tools.readSession.mockReturnValue('session-0')
    await h.run()
    const payment = new LoopDriverPayment(
      'loop-1',
      h.deps,
      {
        row: h.row,
        phase: () => null,
        isClockRunning: () => true,
        accrue: () => undefined,
        forgetIteration: () => undefined
      },
      h.deps.now ?? Date.now
    )
    payment.begin()
    await payment.readLateUsage()
    await replaceAgent(h)
    h.tools.readSessionUsage.mockResolvedValue({ costUsd: 0.5, totalTokens: 10 })
    await payment.readLateUsage()
    expect(budgetOf(h).costMicros.spent).not.toBe(500_000)

    payment.agentReplaced()
    await payment.readLateUsage()
    expect(budgetOf(h).costMicros.spent).toBe(500_000)
    await payment.readLateUsage()
    expect(budgetOf(h).costMicros.spent).toBe(500_000)
  })
})
