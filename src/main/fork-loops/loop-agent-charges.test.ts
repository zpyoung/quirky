import { afterEach, describe, expect, it } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { adaptiveLoop, budgetOf, scriptTurns } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness, FAIL } from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

async function workedLoop(config: Partial<LoopConfig> = {}, agent: 'claude' | 'codex' = 'claude') {
  const h = createHarness({
    paid: true,
    tree: () => 'same',
    config: adaptiveLoop({ caps: { maxIterations: 1 }, ...config }),
    loop: { agent },
    checks: [FAIL]
  })
  scriptTurns(h, [{ ms: 1000, costUsd: 0.1 }])
  await h.run()
  return h
}

describe('ending a session early', () => {
  it('counts each change once, however often a restart repeats it', async () => {
    const h = await workedLoop({ budget: { maxResets: 2 } })
    const before = budgetOf(h)
    expect(h.ledger.resetsLeft(h.row())).toBe(2)

    h.ledger.chargeReset('loop-1', 1)
    h.ledger.chargeReset('loop-1', 1)
    expect(h.ledger.resetsLeft(h.row())).toBe(1)

    h.ledger.chargeReset('loop-1', 2)
    h.ledger.chargeReset('loop-1', 3)
    expect(h.ledger.resetsLeft(h.row())).toBe(0)
    expect(budgetOf(h)).toEqual({
      ...before,
      resets: { used: 3, limit: 2 },
      counts: expect.anything()
    })
  })

  it('is kept for the record without a limit', async () => {
    const h = await workedLoop()
    h.ledger.chargeReset('loop-1', 1)
    expect(h.ledger.resetsLeft(h.row())).toBeNull()
    expect(budgetOf(h).resets.used).toBe(1)
  })
})

describe('what a review may spend', () => {
  it("is a dollar, bounded by the critic's own CLI, from what is kept for final checks", async () => {
    const h = await workedLoop({ caps: { maxIterations: 1, maxCostUsd: 3 } }, 'codex')
    const round = { loopId: 'loop-1', reason: 'verify' as const }
    const granted = h.ledger.startCall(round, {
      kind: 'reviewer',
      agent: 'claude',
      signalId: '#critic',
      timeoutMs: 1000
    })
    expect(granted).toMatchObject({ ok: true, maxCostUsd: 1 })
    const [call] = h.ledger.read(h.row()).operations.slice(-1)
    expect(h.ledger.read(h.row()).state.operations[call?.opId ?? '']?.request).toMatchObject({
      kind: 'reviewer',
      pool: 'final'
    })
  })
})

describe('the history of a loop', () => {
  it('names what a person let its agents do', async () => {
    const h = await workedLoop()
    h.ledger.changeLimits('loop-1', 'desktop', h.row, () =>
      h.store.updateLoop('loop-1', { config: { ...h.row().config, agents: TWO_AGENTS } })
    )
    expect(h.ledger.events('loop-1').filter(({ kind }) => kind === 'granted')).toMatchObject([
      { by: 'desktop', detail: 'let a stalled loop also try other agents' },
      { detail: 'let another agent work on the loop: second (codex)' }
    ])
  })
})
