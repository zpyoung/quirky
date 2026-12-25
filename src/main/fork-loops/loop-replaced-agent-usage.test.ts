import { afterEach, describe, expect, it } from 'vitest'
import { LoopAgentChangeStore } from './loop-agent-change-store'
import { TO_SECOND } from './loop-agent-change.test-support'
import { launchLoopAgent } from './loop-agent-launch'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { sessionReaderOf } from './loop-attempt-spending'
import { adaptiveLoop, budgetOf, scriptTurns } from './loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  type Harness
} from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

function loopWithPool(maxIterations: number): Harness {
  const h = createHarness({
    paid: true,
    tree: () => 'same',
    config: adaptiveLoop({ agents: TWO_AGENTS, caps: { maxIterations } }),
    checks: Array(maxIterations).fill(FAIL)
  })
  h.deps.agents = new LoopAgentChangeStore(h.database)
  return h
}

/** Codex takes over in a tab of its own, as a finished rotation leaves it. */
async function rotate(h: Harness): Promise<void> {
  const agents = new LoopAgentChangeStore(h.database)
  const pane = await launchLoopAgent(h.runtime, h.row())
  const change = agents.begin(
    'loop-1',
    {
      ...TO_SECOND,
      toMember: 'second',
      scope: 'loop',
      claim: null,
      objectiveRevision: 1,
      configRevision: 1,
      restoreEpoch: 0,
      afterN: 1
    },
    { agent: 'codex', model: 'gpt-5.5-codex', effort: null, permission: 'ask', argsDigest: null }
  )
  agents.launched('loop-1', change, pane)
  agents.releasing('loop-1', change)
  agents.done('loop-1', change, 'exited')
  const { tabId, paneKey, ptyId } = pane
  h.store.updateLoop('loop-1', { tabId, paneKey, ptyId })
}

describe('what each agent of a loop has used', () => {
  it('is read from the session of the agent that works', async () => {
    const h = loopWithPool(1)
    await rotate(h)
    scriptTurns(h, [{ ms: 1000, costUsd: 0.25 }])
    await h.run()
    expect(h.tools.readUsage).toHaveBeenCalledWith('tab-1:leaf-1', 'wt-1', 'codex')
    expect(Object.keys(h.ledger.read(h.row()).state.sources)).toEqual(['codex:session-1'])
    expect(budgetOf(h).costMicros.spent).toBe(250_000)
  })

  it('is still read for an agent that was replaced, while the next one works', async () => {
    const h = loopWithPool(1)
    h.tools.readSession.mockReturnValue('session-0')
    h.steps.push(() => ({ kind: 'settled', settledAt: h.state.clock }))
    await h.run()
    expect(h.row().costUsd).toBeNull()

    await rotate(h)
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
})
