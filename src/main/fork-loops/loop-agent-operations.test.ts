import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeChangeWorlds } from './loop-agent-change.test-support'
import { createLoopAgentOperations } from './loop-agent-operations'
import { LoopAgentReports } from './loop-agent-reporting'
import type { LoopCaller } from './loop-caller'
import { createCriticRound } from './loop-critic-round.test-support'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeChangeWorlds()
})

const PERSON: LoopCaller = { kind: 'local-cli', paneKey: null, terminalHandle: null }
const WORKER = { paneKey: 'tab-9:worker', ptyId: 'pty-9' }

async function reviewed() {
  const { world: h, run } = createCriticRound()
  h.work()
  await run()
  const { loops, agents } = h.host
  const { attempts, reviews, standings } = h
  const refresh = vi.fn((_loopId: string) => undefined)
  const operations = createLoopAgentOperations({
    service: { get: () => null, refresh },
    store: loops,
    agentServices: {
      reviews,
      reports: new LoopAgentReports({
        loops,
        agents,
        attempts,
        reviews,
        standings,
        members: async () => h.state.members,
        changed: () => undefined
      })
    },
    races: { panesOf: () => [{ ...WORKER, raceId: 'race-1' }] },
    runtime: createHarness({}).runtime
  })
  return { ...h, operations, refresh }
}

describe("overruling a critic's finding", () => {
  it('needs a person, whatever the agents of the loop think of it', async () => {
    const h = await reviewed()
    const [finding] = (await h.operations.agents('loop-1')).findings
    const dismiss = (caller: LoopCaller) =>
      h.operations.dismissFinding(
        { loopId: 'loop-1', findingId: finding?.id ?? '', reason: 'It is cleared on exit' },
        caller
      )
    for (const { paneKey } of [h.row(), WORKER]) {
      await expect(dismiss({ ...PERSON, paneKey })).rejects.toMatchObject({
        code: 'loop_limit_refused'
      })
    }
    expect((await h.operations.agents('loop-1')).summary.openFindings).toBe(1)

    const report = await dismiss(PERSON)
    expect(report.summary.openFindings).toBe(0)
    expect(report.findings).toMatchObject([
      { closed: { by: { person: true, reason: 'It is cleared on exit' } } }
    ])
    expect(h.refresh).toHaveBeenCalledWith('loop-1')
  })
})
