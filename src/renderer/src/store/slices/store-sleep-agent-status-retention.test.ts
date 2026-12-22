import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import './store-pty-dispatcher-mock-fixture'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { reportAgent, resetSleepDoubles, retainedRow, seedSleepStore } from './store-sleep-fixture'
import { makeTab } from './store-test-helpers'
import { WT1, WT2, worktreeAt } from './store-workspace-scenario-fixture'

const mockApi = createStoreCascadesMockApi()
const AUTO = 'auto-hibernate-completed-agent' as const

type Store = ReturnType<typeof seedSleepStore>

const sleep = (
  store: Store,
  opts: { sleepingPaneKeys?: string[]; shutdownReason?: typeof AUTO } = {}
) => store.getState().shutdownWorktreeTerminals(WT1, { keepIdentifiers: true, ...opts })

function seedTwoWorkspaces(ptyIds: Record<string, string[]>): Store {
  return seedSleepStore({
    state: {
      worktreesByRepo: { repo1: [worktreeAt(WT1), worktreeAt(WT2)] },
      tabsByWorktree: {
        [WT1]: [makeTab({ id: 'tab-1', worktreeId: WT1, title: 'Codex' })],
        [WT2]: [makeTab({ id: 'tab-2', worktreeId: WT2, title: 'Codex' })]
      },
      ptyIdsByTabId: ptyIds
    }
  })
}

// Why: sleep must drop live + retained agent-status rows, else a mid-turn agent stays "working" until the 30-min stale TTL.
describe('shutdownWorktreeTerminals (sleep) — agent status hygiene', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSleepDoubles(mockApi)
  })

  it('drops the live row and its acknowledgement on sleep so the folded workspace shows nothing', async () => {
    const store = seedSleepStore()
    store
      .getState()
      .setAgentStatus('tab-1:0', { state: 'working', prompt: 'p', agentType: 'claude' })
    store.getState().acknowledgeAgents(['tab-1:0'])
    expect(store.getState().agentStatusByPaneKey['tab-1:0']).toBeDefined()
    expect(store.getState().acknowledgedAgentsByPaneKey['tab-1:0']).toBeGreaterThan(0)

    await sleep(store)

    expect(store.getState().agentStatusByPaneKey['tab-1:0']).toBeUndefined()
    expect(store.getState().acknowledgedAgentsByPaneKey['tab-1:0']).toBeUndefined()
  })

  it('captures resumable provider session metadata before dropping sleep-time rows', async () => {
    const store = seedSleepStore({ tab: { title: 'Codex' } })
    reportAgent(store, 'tab-1:0', {
      state: 'working',
      prompt: 'resume this',
      at: Date.now(),
      session: 'codex-session-1'
    })

    await sleep(store)

    const state = store.getState()
    expect(state.agentStatusByPaneKey['tab-1:0']).toBeUndefined()
    expect(state.sleepingAgentSessionsByPaneKey['tab-1:0']).toMatchObject({
      paneKey: 'tab-1:0',
      tabId: 'tab-1',
      worktreeId: WT1,
      agent: 'codex',
      origin: 'worktree-sleep',
      providerSession: { key: 'session_id', id: 'codex-session-1' },
      prompt: 'resume this',
      terminalTitle: 'Codex'
    })
  })

  it('captures allowlisted done live sleeping pane sessions during manual sleep', async () => {
    const store = seedSleepStore({ tab: { title: 'Codex' } })
    reportAgent(store, 'tab-1:live', {
      state: 'done',
      prompt: 'resume live',
      session: 'live-session'
    })
    store.getState().retainAgents([
      retainedRow('tab-1:retained', 900, 'old retained', {
        title: 'Old Codex',
        session: 'old-session'
      })
    ])

    await sleep(store, { sleepingPaneKeys: ['tab-1:live'] })

    const state = store.getState()
    expect(state.sleepingAgentSessionsByPaneKey['tab-1:live']).toMatchObject({
      origin: 'worktree-sleep',
      state: 'done',
      providerSession: { key: 'session_id', id: 'live-session' }
    })
    // Outside the allowlist, so manual sleep never claimed it.
    expect(state.sleepingAgentSessionsByPaneKey['tab-1:retained']).toBeUndefined()
  })

  it('retains only clean slept completions during automatic hibernation', async () => {
    const store = seedTwoWorkspaces({ 'tab-1': ['pty-1'], 'tab-2': ['pty-2'] })
    const live = { prompt: 'new retained prompt', session: 'live-session' }
    reportAgent(store, 'tab-1:live', { ...live, state: 'working', at: 1800 })
    reportAgent(store, 'tab-1:live', {
      ...live,
      state: 'done',
      at: 2000,
      lastAssistantMessage: 'new final message',
      interrupted: false
    })
    store.getState().retainAgents([
      retainedRow('tab-1:live', 1000, 'stale same-pane prompt', {
        title: 'Old Codex',
        session: 'old-session'
      }),
      retainedRow('tab-1:retained', 1500, 'unslept retained prompt'),
      retainedRow('tab-2:retained', 1600, 'other retained prompt', { worktreeId: WT2 })
    ])
    store.getState().acknowledgeAgents(['tab-1:live', 'tab-1:retained', 'tab-2:retained'])
    const liveAck = store.getState().acknowledgedAgentsByPaneKey['tab-1:live']
    store.getState().setMigrationUnsupportedPty({
      ptyId: 'pty-legacy',
      worktreeId: WT1,
      paneKey: 'tab-1:legacy',
      reason: 'legacy-numeric-pane-key',
      source: 'local',
      updatedAt: 1700
    })

    await sleep(store, { shutdownReason: AUTO, sleepingPaneKeys: ['tab-1:live'] })

    const state = store.getState()
    expect(state.agentStatusByPaneKey['tab-1:live']).toBeUndefined()
    expect(state.retainedAgentsByPaneKey['tab-1:live']).toMatchObject({
      worktreeId: WT1,
      startedAt: 1800,
      entry: {
        prompt: 'new retained prompt',
        lastAssistantMessage: 'new final message',
        providerSession: { key: 'session_id', id: 'live-session' }
      }
    })
    expect(state.sleepingAgentSessionsByPaneKey['tab-1:live']).toMatchObject({
      paneKey: 'tab-1:live',
      origin: 'worktree-sleep',
      providerSession: { key: 'session_id', id: 'live-session' }
    })
    expect(state.retainedAgentsByPaneKey['tab-1:retained']).toBeUndefined()
    expect(state.retainedAgentsByPaneKey['tab-2:retained']).toBeDefined()
    expect(state.acknowledgedAgentsByPaneKey['tab-1:live']).toBe(liveAck)
    expect(state.acknowledgedAgentsByPaneKey['tab-1:retained']).toBeUndefined()
    expect(state.acknowledgedAgentsByPaneKey['tab-2:retained']).toBeGreaterThan(0)
    expect(state.migrationUnsupportedByPtyId['pty-legacy']).toBeUndefined()
    expect(state.retentionSuppressedPaneKeys['tab-1:live']).toBeUndefined()
  })

  it('does not retain interrupted, non-done, or retained-only rows on automatic hibernation', async () => {
    const store = seedSleepStore({ tab: { title: 'Codex' } })
    const paneKeys = ['tab-1:interrupted', 'tab-1:working', 'tab-1:retained-only']
    store.getState().setAgentStatus('tab-1:interrupted', {
      state: 'done',
      prompt: 'cancelled',
      agentType: 'codex',
      interrupted: true
    })
    store.getState().setAgentStatus('tab-1:working', {
      state: 'working',
      prompt: 'still working',
      agentType: 'codex'
    })
    store.getState().retainAgents([retainedRow('tab-1:retained-only', 1000, 'retained only')])
    store.getState().acknowledgeAgents(paneKeys)

    await sleep(store, { shutdownReason: AUTO, sleepingPaneKeys: paneKeys })

    const state = store.getState()
    for (const paneKey of paneKeys) {
      expect(state.sleepingAgentSessionsByPaneKey[paneKey]).toBeUndefined()
      expect(state.retainedAgentsByPaneKey[paneKey]).toBeUndefined()
      expect(state.acknowledgedAgentsByPaneKey[paneKey]).toBeUndefined()
    }
    expect(state.retentionSuppressedPaneKeys['tab-1:interrupted']).toBe(true)
    expect(state.retentionSuppressedPaneKeys['tab-1:working']).toBe(true)
  })

  it('does not preserve provider session metadata when a pane switches agent type', async () => {
    const store = seedSleepStore({ tab: { title: 'Claude' } })
    reportAgent(store, 'tab-1:0', {
      state: 'done',
      prompt: 'codex prompt',
      interrupted: false,
      session: 'codex-session-1'
    })
    reportAgent(store, 'tab-1:0', {
      state: 'working',
      prompt: 'claude prompt',
      agentType: 'claude',
      at: 2000
    })
    const liveEntry = store.getState().agentStatusByPaneKey['tab-1:0']
    expect(liveEntry?.agentType).toBe('claude')
    expect(liveEntry?.providerSession).toBeUndefined()

    await sleep(store)

    const state = store.getState()
    expect(state.agentStatusByPaneKey['tab-1:0']).toBeUndefined()
    expect(state.sleepingAgentSessionsByPaneKey['tab-1:0']).toBeUndefined()
  })

  it('drops retainedAgentsByPaneKey entries for the slept worktree', async () => {
    const store = seedTwoWorkspaces({ 'tab-1': ['pty-1'] })
    const claude = { title: 'Claude', agentType: 'claude' as const }
    const paneKeys = ['tab-1:0', 'tab-orphan:0', 'tab-2:0']
    // Retained rows render by worktreeId, so sleep must sweep the orphan row too, not just tab prefixes.
    store
      .getState()
      .retainAgents([
        retainedRow('tab-1:0', 1000, 'finished prompt', claude),
        retainedRow('tab-orphan:0', 1001, 'orphaned finished prompt', claude),
        retainedRow('tab-2:0', 1002, 'other prompt', { ...claude, worktreeId: WT2 })
      ])
    for (const paneKey of paneKeys) {
      expect(store.getState().retainedAgentsByPaneKey[paneKey]).toBeDefined()
    }
    store.getState().acknowledgeAgents(paneKeys)

    await sleep(store)

    const state = store.getState()
    expect(state.retainedAgentsByPaneKey['tab-1:0']).toBeUndefined()
    expect(state.retainedAgentsByPaneKey['tab-orphan:0']).toBeUndefined()
    expect(state.retainedAgentsByPaneKey['tab-2:0']).toBeDefined()
    expect(state.acknowledgedAgentsByPaneKey['tab-1:0']).toBeUndefined()
    expect(state.acknowledgedAgentsByPaneKey['tab-orphan:0']).toBeUndefined()
    expect(state.acknowledgedAgentsByPaneKey['tab-2:0']).toBeGreaterThan(0)
  })

  // Why: sleep folds retained rows too, so the next retention sync must not recreate a slept `done`
  // row; a suppressor from a prior dismissal must also survive, else the dismissed row resurfaces.
  it.each([
    ['plants a retention suppressor for a previously-live `done` row', undefined],
    ['preserves an existing retention suppressor', true]
  ] as const)('%s on sleep', async (_title, before) => {
    const store = seedSleepStore({
      state: before ? { retentionSuppressedPaneKeys: { 'tab-1:0': before } } : {}
    })
    if (!before) {
      store
        .getState()
        .setAgentStatus('tab-1:0', { state: 'done', prompt: 'p', agentType: 'claude' })
    }
    expect(store.getState().retentionSuppressedPaneKeys['tab-1:0']).toBe(before)

    await sleep(store)

    expect(store.getState().retentionSuppressedPaneKeys['tab-1:0']).toBe(true)
  })

  it('still wipes retained + ack entries under remove-worktree shutdown', async () => {
    const store = seedSleepStore()
    store
      .getState()
      .setAgentStatus('tab-1:0', { state: 'working', prompt: 'p', agentType: 'claude' })
    store.getState().acknowledgeAgents(['tab-1:0'])
    store.getState().retainAgents([
      retainedRow('tab-1:0', 1000, 'p', {
        title: 'Claude',
        agentType: 'claude'
      })
    ])

    // Default opts (no keepIdentifiers) => remove-worktree path.
    await store.getState().shutdownWorktreeTerminals(WT1)

    const state = store.getState()
    expect(state.agentStatusByPaneKey['tab-1:0']).toBeUndefined()
    expect(state.retainedAgentsByPaneKey['tab-1:0']).toBeUndefined()
    expect(state.acknowledgedAgentsByPaneKey['tab-1:0']).toBeUndefined()
  })
})
