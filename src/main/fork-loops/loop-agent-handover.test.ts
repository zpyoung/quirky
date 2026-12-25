import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_DID_NOT_STOP } from '../../shared/fork-loops/loop-agent-change-detail'
import { TO_SECOND } from './loop-agent-change.test-support'
import { LoopAgentHandover } from './loop-agent-handover'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { createLoopAgentServices } from './loop-agent-services'
import { LoopAttemptStore } from './loop-attempt-store'
import { adaptiveLoop } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import type { LoopWorkerHandoffPort } from './loop-worker-handoff'

afterEach(closeHarnessDatabases)

function createHandover({ handoff }: { handoff?: LoopWorkerHandoffPort } = {}) {
  const h = createHarness({ paid: true, config: adaptiveLoop({ agents: TWO_AGENTS }) })
  const { database, store: loops, attempts: recorder, ledger } = h
  const services = createLoopAgentServices({
    database,
    loops,
    attempts: new LoopAttemptStore(database),
    recorder,
    ledger,
    sources: {
      detectInstalled: async () => ['claude', 'codex'],
      settings: () => ({}),
      readUsageLimit: () => null,
      acceptsOpenCodeModel: async () => false
    }
  })
  const abort = new AbortController()
  const state = { isClosing: false }
  const handover = new LoopAgentHandover(
    'loop-1',
    { ...h.deps, agentServices: services, ...(handoff ? { handoff } : {}) },
    {
      now: () => h.state.clock,
      watch: () => ({
        onBlocked: () => undefined,
        onUnblocked: () => undefined,
        onPhase: () => undefined,
        onHoldStart: () => undefined,
        onHoldEnd: () => undefined
      }),
      control: () => ({ signal: abort.signal, isClosing: () => state.isClosing })
    }
  )
  return { h, services, handover, abort, state }
}

describe("a driver changing its loop's agent", () => {
  it('goes on with the new agent, and holds the tab until the old one is gone', async () => {
    const { h, handover } = createHandover()
    const change = handover.change(TO_SECOND)
    expect(handover.isRunning()).toBe(true)
    await handover.idle()
    expect(h.row().ptyId).toBe('pty-1')
    expect(await change).toEqual({ kind: 'go-on', replaced: { note: [] } })
    expect(handover.isRunning()).toBe(false)
  })

  it('never runs two changes at once', async () => {
    const { h, services, handover } = createHandover()
    const results = await Promise.all([
      handover.change(TO_SECOND),
      handover.settle(),
      handover.change({
        ...TO_SECOND,
        to: { member: 'main', binding: null, permission: null }
      })
    ])
    expect(results.map(({ kind }) => kind)).toEqual(['go-on', 'go-on', 'go-on'])
    expect(services.agents.sessions('loop-1').map(({ state }) => state)).toEqual([
      'released',
      'released',
      'active'
    ])
    expect(h.runtime.closeTerminalTab.mock.calls.flat()).toEqual(['term-0', 'term-1'])
  })

  it('pauses for a person when nobody saw the old agent stop', async () => {
    const { h, handover } = createHandover()
    h.runtime.closeTerminalTab.mockImplementation(async (handle) => ({
      handle,
      tabId: 'tab',
      closeMode: 'tab' as const,
      ptyKilled: false
    }))
    expect(await handover.change(TO_SECOND)).toEqual({
      kind: 'pause',
      reason: 'ask-before-next',
      detail: AGENT_DID_NOT_STOP
    })
  })

  it('keeps the old agent and decides again when the new one could not start', async () => {
    const { h, handover } = createHandover()
    h.runtime.launchAgentTerminal.mockRejectedValue(new Error('no terminal'))
    expect(await handover.change(TO_SECOND)).toEqual({ kind: 'go-on', replaced: null })
    expect(h.row().ptyId).toBe('pty-0')
  })

  it('pauses instead of asking for ever when the handoff is refused', async () => {
    const { h, handover } = createHandover({
      handoff: { prepare: () => ({ ok: false, reason: 'The notes could not be read' }) }
    })
    expect(await handover.change(TO_SECOND)).toEqual({
      kind: 'pause',
      reason: 'ask-before-next',
      detail: 'The notes could not be read'
    })
    expect(h.runtime.launchAgentTerminal).not.toHaveBeenCalled()
  })

  it('stores nothing more once Quirky closes, and the next start drops the change', async () => {
    const { h, services, handover, state } = createHandover()
    h.runtime.launchAgentTerminal.mockImplementationOnce(async () => {
      state.isClosing = true
      return { ...(await h.runtime.createTerminal('id:wt-1', { startupAgent: 'codex' })) }
    })
    expect(await handover.change(TO_SECOND)).toEqual({ kind: 'closing' })
    expect(services.agents.open('loop-1')).toMatchObject({ state: 'launching' })

    state.isClosing = false
    expect(await handover.settle()).toEqual({ kind: 'go-on', replaced: null })
    expect(services.agents.open('loop-1')).toBeNull()
    expect(h.row().ptyId).toBe('pty-0')
  })
})
