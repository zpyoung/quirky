import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_DID_NOT_STOP } from '../../shared/fork-loops/loop-agent-change-detail'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { TO_SECOND } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { createLoopAgentServices } from './loop-agent-services'
import { sessionBindingOf } from './loop-agent-sessions'
import { LoopAttemptStore } from './loop-attempt-store'
import { createLoopCallMeter } from './loop-budget-call-meter'
import { LoopBudgetLedger } from './loop-budget-ledger'
import { LoopBudgetStore } from './loop-budget-store'
import { adaptiveLoop } from './loop-budget.test-support'
import type { LoopCaller } from './loop-caller'
import {
  closeHarnessDatabases,
  codeOf,
  CONFIG,
  createHarness,
  INPUT
} from './loop-service.test-support'

afterEach(closeHarnessDatabases)

const PLANNED: LoopConfig = { ...CONFIG, ...adaptiveLoop({ agents: TWO_AGENTS, noProgress: true }) }
const PERSON: LoopCaller = { kind: 'desktop', paneKey: null, terminalHandle: null }
const OWN_AGENT: LoopCaller = { kind: 'local-cli', paneKey: 'tab-0:leaf-0', terminalHandle: null }

/** A service that can act on agent plans, on a host where the agents in `installed` can start. */
function createService(options: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness({ hold: true, ...options })
  const { database, store: loops } = h
  const now = (): number => h.state.clock
  const ledger = new LoopBudgetLedger(database, new LoopBudgetStore(database, now), now)
  const installed = { agents: ['claude', 'codex'], whileAsked: (): void => undefined }
  const services = createLoopAgentServices({
    database,
    loops,
    attempts: new LoopAttemptStore(database),
    recorder: { report: () => ({ version: 1, attempts: [], findings: [], omitted: 0 }) },
    ledger,
    sources: {
      detectInstalled: async () => {
        installed.whileAsked()
        return installed.agents
      },
      settings: () => ({}),
      readUsageLimit: () => null,
      acceptsOpenCodeModel: async () => false
    },
    now
  })
  Object.assign(h.deps.driverDeps, {
    agents: services.agents,
    agentServices: services,
    ledger,
    meterFor: (round: Parameters<typeof createLoopCallMeter>[1]) =>
      createLoopCallMeter(ledger, round, now)
  })
  h.runtime.closeTerminalTab.mockImplementation(async (handle) => {
    for (const [key, pane] of h.panes) {
      if (pane.handle === handle) {
        h.panes.delete(key)
      }
    }
    return { handle, tabId: 'tab', closeMode: 'tab' as const, ptyKilled: true }
  })

  /** A paused loop whose change to the second agent stopped at `state`, with both agents open. */
  const seedChanging = (state: 'launched' | 'releasing' | 'blocked'): void => {
    const loop = h.seed({ config: PLANNED })
    h.addPane('tab-0:leaf-0', 'term-0', 'pty-0')
    h.addPane('tab-9:leaf-9', 'term-9', 'pty-9')
    const { to, ...request } = TO_SECOND
    const change = services.agents.begin(
      loop.id,
      { ...request, ...services.standings.basisOf(loop), toMember: to.member },
      sessionBindingOf(loop, to.member, to.binding && { ...to, binding: to.binding })
    )
    services.agents.launched(loop.id, change, {
      tabId: 'tab-9',
      paneKey: 'tab-9:leaf-9',
      ptyId: 'pty-9'
    })
    if (state !== 'launched') {
      services.agents.releasing(loop.id, change)
    }
    if (state === 'blocked') {
      services.agents.blocked(loop.id, change, AGENT_DID_NOT_STOP)
      loops.updateLoop(loop.id, {
        pauseReason: 'ask-before-next',
        pauseDetail: AGENT_DID_NOT_STOP
      })
    }
  }
  const openPanes = (): string[] => [...h.panes.values()].map(({ ptyId }) => ptyId)
  return { ...h, services, installed, seedChanging, openPanes }
}

describe('a plan that counts on other agents', () => {
  it('is refused before anything starts when none of them can take over', async () => {
    const { service, runtime, installed } = createService()
    installed.agents = ['claude']
    await expect(service.create({ ...INPUT, config: PLANNED })).rejects.toMatchObject({
      code: 'loop_config_unsupported',
      message: expect.stringContaining('None of the other agents can take over')
    })
    expect(runtime.launchAgentTerminal).not.toHaveBeenCalled()

    installed.agents = ['claude', 'codex']
    expect((await service.create({ ...INPUT, config: PLANNED })).state).toBe('running')
  })

  it('is refused by an edit too, which still lets everything else change', async () => {
    const { service, seed, store, installed } = createService()
    seed({ config: PLANNED })
    installed.agents = ['claude']
    const agents = { ...TWO_AGENTS, maxChanges: 3 }
    expect(await codeOf(service.edit('loop-seed', { agents }, {}, PERSON))).toBe(
      'loop_config_unsupported'
    )
    await service.edit('loop-seed', { name: 'Renamed' }, {}, PERSON)
    expect(store.getLoop('loop-seed')).toMatchObject({ name: 'Renamed', config: PLANNED })
  })

  it('never overwrites an edit that came in while the host was asked', async () => {
    const { service, seed, store, installed } = createService()
    seed({ config: PLANNED })
    installed.whileAsked = () => {
      installed.whileAsked = () => undefined
      store.updateLoop('loop-seed', { config: { ...PLANNED, caps: { maxIterations: 7 } } })
    }
    const agents = { ...TWO_AGENTS, maxChanges: 3 }
    expect(await codeOf(service.edit('loop-seed', { agents }, {}, PERSON))).toBe('loop_changed')
    expect(store.getLoop('loop-seed')?.config.caps).toEqual({ maxIterations: 7 })
  })

  it('needs an installed command line for its critic, also when it is added later', async () => {
    const { service, seed } = createService({ evaluatorAvailable: false })
    seed({ config: { ...PLANNED, agents: undefined } })
    const critic = {
      agent: 'claude' as const,
      model: 'opus',
      artifacts: [{ id: 'tests', kind: 'test-report' as const }],
      maxRounds: 2
    }
    const edit = service.edit('loop-seed', { agents: { ...TWO_AGENTS, critic } }, {}, PERSON)
    expect(await codeOf(edit)).toBe('loop_evaluator_unavailable')
  })

  it('shows where the loop stands, and never keeps the loop from being shown', () => {
    const { service, seed, services } = createService()
    seed({ config: PLANNED })
    expect(service.get('loop-seed')?.agents).toMatchObject({
      level: 'other-agents',
      builder: { member: 'main', agent: 'claude' },
      changesUsed: 0
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(services.reports, 'summary').mockImplementation(() => {
      throw new Error('unreadable')
    })
    expect(service.get('loop-seed')).toMatchObject({ id: 'loop-seed', state: 'paused' })
    vi.restoreAllMocks()
  })
})

describe('a paused loop whose agent is being changed', () => {
  it("goes on with the new agent on a person's word that the old one is gone", async () => {
    const { service, seedChanging, services, runtime, panes, prompts } = createService()
    seedChanging('blocked')
    // the host lost the old terminal, so only a person can say what became of it
    panes.delete('tab-0:leaf-0')
    runtime.getPtyLivenessVerdict.mockImplementation((ptyId) =>
      ptyId === 'pty-0'
        ? { status: 'unverifiable', reason: 'lost' }
        : { status: 'live', ptyIds: [ptyId] }
    )
    expect(await codeOf(service.resume('loop-seed', {}, OWN_AGENT))).toBe('loop_limit_refused')
    await service.resume('loop-seed', {}, PERSON)
    await vi.waitFor(() => expect(prompts).toHaveLength(1))
    expect(prompts[0]?.handle).toBe('term-9')
    expect(services.agents.working('loop-seed')?.member).toBe('second')
    await service.shutdown()
  })

  it.each(['launched', 'releasing', 'blocked'] as const)(
    'keeps the old agent and closes the new one when it is stopped (%s)',
    async (state) => {
      const { service, seedChanging, services, store, openPanes } = createService()
      seedChanging(state)
      expect((await service.stop('loop-seed', 'now')).state).toBe('stopped')
      expect(services.agents.open('loop-seed')).toBeNull()
      expect(openPanes()).toEqual(['pty-0'])
      expect(store.getLoop('loop-seed')).toMatchObject({ state: 'stopped', ptyId: 'pty-0' })
    }
  )

  it('is stopped even when the change cannot be dropped', async () => {
    const { service, seedChanging, services } = createService()
    seedChanging('launched')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(services.agents, 'ended').mockImplementation(() => {
      throw new Error('disk full')
    })
    expect((await service.stop('loop-seed', 'now')).state).toBe('stopped')
    expect(warn).toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('stops the loop that someone resumed while the change was dropped', async () => {
    const { service, seedChanging, store, runtime, prompts } = createService()
    seedChanging('launched')
    const close = runtime.closeTerminalTab.getMockImplementation()
    let resumed: Promise<unknown> = Promise.resolve()
    runtime.closeTerminalTab.mockImplementationOnce(async (handle) => {
      resumed = service.resume('loop-seed', {}, PERSON)
      await resumed
      return close?.(handle) ?? { handle, tabId: 'tab', closeMode: 'tab', ptyKilled: true }
    })
    await service.stop('loop-seed', 'now')
    await resumed
    await vi.waitFor(() => expect(store.getLoop('loop-seed')?.state).toBe('stopped'))
    await service.shutdown()
    expect(prompts).toEqual([])
  })

  it('opens no tab for an agent that is being ended', async () => {
    const { service, seedChanging, panes, runtime } = createService()
    seedChanging('releasing')
    panes.delete('tab-0:leaf-0')
    await expect(service.openTab('loop-seed')).rejects.toMatchObject({
      code: 'loop_invalid_transition',
      message: expect.stringContaining('changing its agent')
    })
    expect(runtime.launchAgentTerminal).not.toHaveBeenCalled()
  })
})

it('opens the tab of the agent that works now, not of the one the loop began with', async () => {
  const { service, seedChanging, services, panes, store, runtime } = createService()
  seedChanging('releasing')
  const change = services.agents.open('loop-seed')
  if (!change) {
    throw new Error('no change is open')
  }
  services.agents.done('loop-seed', change, 'exited')
  store.updateLoop('loop-seed', { tabId: 'tab-9', paneKey: 'tab-9:leaf-9', ptyId: 'pty-9' })
  panes.clear()
  await service.openTab('loop-seed')
  expect(runtime.launchAgentTerminal.mock.calls).toMatchObject([
    ['id:wt-1', { agent: 'codex', launchOverrides: { model: 'gpt-5.5-codex' } }]
  ])
  expect(services.agents.working('loop-seed')).toMatchObject({ member: 'second', ptyId: 'pty-1' })
})
