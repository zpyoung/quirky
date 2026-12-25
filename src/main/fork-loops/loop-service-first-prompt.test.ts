import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopServiceRuntime } from './loop-service'
import {
  closeHarnessDatabases,
  COMPOSER,
  createHarness,
  INPUT,
  scriptReadiness,
  TRUST_DIALOG,
  waitOf,
  type LoopServiceHarness
} from './loop-service.test-support'

afterEach(closeHarnessDatabases)

describe('LoopService first prompt to a just-launched agent', () => {
  it.each([
    ['created', async (h: LoopServiceHarness) => (await h.service.create(INPUT)).id],
    [
      'reopened',
      async (h: LoopServiceHarness) => {
        h.seed({ detached: true })
        await h.service.openTab('loop-seed')
        return (await h.service.resume('loop-seed')).id
      }
    ]
  ])('waits for the composer of a %s agent, asking the user about a dialog', async (_how, open) => {
    const h = createHarness()
    const polls = scriptReadiness(h, [new Error('timeout'), TRUST_DIALOG, COMPOSER])

    const id = await open(h)
    await vi.waitFor(() => expect(h.store.getLoop(id)?.state).toBe('completed'))

    expect(polls).toEqual([
      ['running', 0],
      ['running', 0],
      ['needs-you', 0]
    ])
    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-1'])
    expect(h.notifications).toEqual(['needs-you', 'completed'])
    expect(h.runtime.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })

  it('prompts an agent that never signals it is ready, without relaunching it', async () => {
    const h = createHarness()
    const runtime: LoopServiceRuntime = h.runtime
    runtime.waitForTerminal = async (_handle, options) => {
      h.state.clock += options?.timeoutMs ?? 0
      throw new Error('timeout')
    }
    // no inventory has covered a pty this new
    runtime.getPtyLivenessVerdict = () => null

    const { id } = await h.service.create(INPUT)
    await vi.waitFor(() => expect(h.store.getLoop(id)?.state).toBe('completed'))

    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-1'])
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
  })

  it('stops needing the user once the agent showing the dialog exits', async () => {
    const h = createHarness()
    const polls = scriptReadiness(h, [TRUST_DIALOG, waitOf({ status: 'exited' }), COMPOSER])

    const { id } = await h.service.create(INPUT)
    await vi.waitFor(() => expect(h.store.getLoop(id)?.state).toBe('completed'))

    expect(polls.map(([state]) => state)).toEqual(['running', 'needs-you', 'running'])
    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-2'])
  })
})
