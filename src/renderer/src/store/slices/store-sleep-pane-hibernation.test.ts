import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import { ptyDispatcherMocks } from './store-pty-dispatcher-mock-fixture'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import {
  LEAF,
  PANE_KEY,
  SIBLING_LEAF,
  SIBLING_PANE_KEY,
  answerRuntimeRpc,
  leafLayout,
  liveResumeAnchor,
  reportAgent,
  resetSleepDoubles,
  seedSleepStore,
  type SleepSeed
} from './store-sleep-fixture'
import { WT1, splitLayout } from './store-workspace-scenario-fixture'

const mockApi = createStoreCascadesMockApi()
const { unregisterPtyDataHandlers, restorePtyDataHandlersAfterFailedShutdown } = ptyDispatcherMocks

type Store = ReturnType<typeof seedSleepStore>

const agentTab = { title: 'Codex', ptyId: 'pty-agent' }

function seedSinglePane(ptyId = 'pty-agent', seed: SleepSeed = {}): Store {
  return seedSleepStore({
    ptyIds: [ptyId],
    tab: { ...agentTab, ptyId },
    layout: leafLayout(ptyId),
    ...seed
  })
}

function seedSplitPanes(seed: SleepSeed = {}): Store {
  return seedSleepStore({
    ptyIds: ['pty-agent', 'pty-shell'],
    tab: agentTab,
    layout: splitLayout(LEAF, SIBLING_LEAF, { [LEAF]: 'pty-agent', [SIBLING_LEAF]: 'pty-shell' }),
    ...seed
  })
}

/** Split panes published by a runtime, with a local PTY colliding with the target's raw handle. */
function seedRuntimeSplit(ptyIds: string[]): Store {
  return seedSleepStore({
    runtime: 'runtime-1',
    ptyIds,
    tab: { title: 'Codex' },
    layout: splitLayout(LEAF, SIBLING_LEAF, {
      [LEAF]: 'remote:env-1@@terminal-1',
      [SIBLING_LEAF]: 'remote:env-1@@terminal-2'
    })
  })
}

function reportFinished(store: Store, session: string | undefined = 'target-session'): void {
  reportAgent(store, PANE_KEY, {
    state: 'done',
    prompt: 'resume target',
    at: 2000,
    startedAt: 1000,
    session
  })
}

const hibernate = (store: Store, ptyId = 'pty-agent', expectedRuntimePtyId?: string) =>
  store.getState().shutdownCompletedAgentPaneForHibernation(WT1, {
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    leafId: LEAF,
    ptyId,
    ...(expectedRuntimePtyId ? { expectedRuntimePtyId } : {})
  })

describe('completed agent pane hibernation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSleepDoubles(mockApi)
  })

  it('automatically hibernates only the completed agent pane and preserves siblings', async () => {
    const dropByWorktree = vi.fn()
    const store = seedSplitPanes({
      state: {
        lastTerminalInputAtByPaneKey: { [PANE_KEY]: 1000, [SIBLING_PANE_KEY]: 1100 },
        pendingIssueCommandSplitByTabId: { 'tab-1': { command: 'issue' } }
      }
    })
    store.setState({ dropAgentStatusByWorktree: dropByWorktree as never })
    reportAgent(store, PANE_KEY, {
      state: 'done',
      prompt: 'resume target',
      lastAssistantMessage: 'done',
      at: 2000,
      startedAt: 1000,
      session: 'target-session'
    })
    reportAgent(store, SIBLING_PANE_KEY, {
      state: 'working',
      prompt: 'keep running',
      agentType: 'claude',
      at: 2100,
      session: 'sibling-session'
    })
    // seeded after the rows: a pane's first working row is a new turn and reads its markers
    store.setState({
      unreadTerminalTabs: { 'tab-1': true },
      unreadTerminalPanes: { [PANE_KEY]: true, [SIBLING_PANE_KEY]: true },
      unreadAgentCompletionPanes: { [PANE_KEY]: true, [SIBLING_PANE_KEY]: true }
    })
    const siblingSleepingRecordBefore =
      store.getState().sleepingAgentSessionsByPaneKey[SIBLING_PANE_KEY]

    await hibernate(store)

    const state = store.getState()
    expect(mockApi.pty.kill).toHaveBeenCalledWith('pty-agent', { keepHistory: true })
    expect(mockApi.pty.kill).not.toHaveBeenCalledWith('pty-shell', expect.anything())
    expect(unregisterPtyDataHandlers).toHaveBeenCalledWith(['pty-agent'])
    expect(unregisterPtyDataHandlers.mock.invocationCallOrder[0]).toBeLessThan(
      mockApi.pty.kill.mock.invocationCallOrder[0]
    )
    expect(state.ptyIdsByTabId['tab-1']).toEqual(['pty-shell'])
    expect(state.tabsByWorktree[WT1]?.[0]?.ptyId).toBe('pty-shell')
    expect(state.terminalLayoutsByTabId['tab-1']?.ptyIdsByLeafId).toEqual({
      [LEAF]: 'pty-agent',
      [SIBLING_LEAF]: 'pty-shell'
    })
    expect(state.sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject({
      origin: 'worktree-sleep',
      providerSession: { key: 'session_id', id: 'target-session' }
    })
    expect(state.sleepingAgentSessionsByPaneKey[SIBLING_PANE_KEY]).toBe(siblingSleepingRecordBefore)
    expect(state.agentStatusByPaneKey[PANE_KEY]).toBeUndefined()
    expect(state.agentStatusByPaneKey[SIBLING_PANE_KEY]).toBeDefined()
    expect(state.retainedAgentsByPaneKey[PANE_KEY]).toMatchObject({
      entry: { lastAssistantMessage: 'done' }
    })
    expect(state.unreadTerminalTabs['tab-1']).toBe(true)
    expect(state.unreadTerminalPanes[PANE_KEY]).toBeUndefined()
    expect(state.unreadTerminalPanes[SIBLING_PANE_KEY]).toBe(true)
    expect(state.unreadAgentCompletionPanes[PANE_KEY]).toBeUndefined()
    expect(state.unreadAgentCompletionPanes[SIBLING_PANE_KEY]).toBe(true)
    expect(state.lastTerminalInputAtByPaneKey[PANE_KEY]).toBeUndefined()
    expect(state.lastTerminalInputAtByPaneKey[SIBLING_PANE_KEY]).toBe(1100)
    expect(state.pendingIssueCommandSplitByTabId['tab-1']).toBeDefined()
    expect(dropByWorktree).not.toHaveBeenCalled()
  })

  it('aborts pane hibernation without side effects when no resume record can be captured', async () => {
    // No capturable resume record means the pane could never wake, so shutdown throws before any suppression or kill.
    const store = seedSplitPanes()
    // A done agent with no provider session yields no resumable sleeping record.
    reportAgent(store, PANE_KEY, {
      state: 'done',
      prompt: 'resume target',
      at: 2000,
      startedAt: 1000
    })

    await expect(hibernate(store)).rejects.toThrow('agent_hibernation_capture_missing')

    const state = store.getState()
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
    expect(state.suppressedPtyExitIds['pty-agent']).toBeUndefined()
    expect(state.sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
    expect(state.ptyIdsByTabId['tab-1']).toEqual(['pty-agent', 'pty-shell'])
    expect(state.agentStatusByPaneKey[PANE_KEY]).toBeDefined()
  })

  it('persists the sleeping record and suppression before issuing the hibernation kill', async () => {
    // pty:exit can beat the kill promise back; the record must be in the store before the kill or the wake never arms.
    const store = seedSinglePane('pty-agent', { tab: { title: 'Claude', ptyId: 'pty-agent' } })
    reportAgent(store, PANE_KEY, {
      state: 'done',
      prompt: 'resume target',
      agentType: 'claude',
      at: 2000,
      startedAt: 1000,
      session: 'sess-ordering-1'
    })
    let recordAtKillTime: unknown = null
    let suppressionAtKillTime: boolean | undefined
    mockApi.pty.kill.mockImplementationOnce(async () => {
      const atKill = store.getState()
      recordAtKillTime = atKill.sleepingAgentSessionsByPaneKey[PANE_KEY]
      suppressionAtKillTime = atKill.suppressedPtyExitIds['pty-agent']
    })

    await hibernate(store)

    expect(mockApi.pty.kill).toHaveBeenCalledWith('pty-agent', { keepHistory: true })
    expect(recordAtKillTime).toMatchObject({
      paneKey: PANE_KEY,
      providerSession: { key: 'session_id', id: 'sess-ordering-1' }
    })
    expect(suppressionAtKillTime).toBe(true)
    // The record must survive the successful kill so the reveal-time wake can consume it.
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeDefined()
  })

  it('keeps manual sleep worktree-wide', async () => {
    const store = seedSleepStore({
      ptyIds: ['pty-agent', 'pty-shell'],
      tab: { ptyId: 'pty-agent' }
    })

    await store.getState().shutdownWorktreeTerminals(WT1, { keepIdentifiers: true })

    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([])
    expect(mockApi.pty.kill).toHaveBeenCalledWith('pty-agent', { keepHistory: true })
    expect(mockApi.pty.kill).toHaveBeenCalledWith('pty-shell', { keepHistory: true })
  })

  // Why the record is written before the kill (pty:exit can beat it back): both it and the suppression must roll back if the kill fails.
  it('does not commit pane sleep state when local target kill fails', async () => {
    const handlerSnapshots = [{ ptyId: 'pty-agent' }]
    mockApi.pty.kill.mockRejectedValueOnce(new Error('kill failed'))
    unregisterPtyDataHandlers.mockReturnValueOnce(handlerSnapshots)
    const store = seedSplitPanes()
    reportFinished(store)

    await expect(hibernate(store)).rejects.toThrow('kill failed')

    const state = store.getState()
    expect(state.ptyIdsByTabId['tab-1']).toEqual(['pty-agent', 'pty-shell'])
    // Why: done resumable agent keeps its origin:'live' anchor (#9454); a failed kill rolls back to it, not undefined, and never commits worktree-sleep.
    expect(state.sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject(
      liveResumeAnchor('target-session')
    )
    expect(state.agentStatusByPaneKey[PANE_KEY]).toBeDefined()
    expect(state.suppressedPtyExitIds['pty-agent']).toBeUndefined()
    expect(restorePtyDataHandlersAfterFailedShutdown).toHaveBeenCalledWith(handlerSnapshots)
  })

  it('rolls back the sleeping record and suppression when the hibernation kill fails', async () => {
    const store = seedSinglePane('pty-agent', { tab: { title: 'Claude', ptyId: 'pty-agent' } })
    reportAgent(store, PANE_KEY, {
      state: 'done',
      prompt: 'resume target',
      agentType: 'claude',
      at: 2000,
      startedAt: 1000,
      session: 'sess-rollback-1'
    })
    mockApi.pty.kill.mockRejectedValueOnce(new Error('kill_failed'))

    await expect(hibernate(store)).rejects.toThrow('kill_failed')

    const state = store.getState()
    expect(state.suppressedPtyExitIds['pty-agent']).toBeUndefined()
    // Why: a done resumable agent retains its origin:'live' recovery anchor (#9454), so a failed shutdown rolls back to it, not to undefined — and must not commit a worktree-sleep record.
    expect(state.sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject(
      liveResumeAnchor('sess-rollback-1', 'claude')
    )
    expect(state.agentStatusByPaneKey[PANE_KEY]).toBeDefined()
  })

  it('uses target-only runtime stop for automatic pane hibernation', async () => {
    const store = seedRuntimeSplit([
      'remote:env-1@@terminal-1',
      'remote:env-1@@terminal-2',
      'terminal-1'
    ])
    answerRuntimeRpc(mockApi, ({ method }) =>
      method === 'terminal.stopExact'
        ? {
            stoppedPtyIds: ['terminal-1'],
            livePtyIds: ['terminal-1', 'terminal-2'],
            postStopVerified: true,
            remainingLivePtyIds: ['terminal-2']
          }
        : undefined
    )
    reportFinished(store)

    await hibernate(store, 'remote:env-1@@terminal-1', 'terminal-1')

    expect(mockApi.runtimeEnvironments.call).toHaveBeenCalledWith(
      expect.objectContaining({
        selector: 'runtime-1',
        method: 'terminal.stopExact',
        params: expect.objectContaining({
          expectedPtyIds: ['terminal-1'],
          keepHistory: true,
          targetOnly: true
        })
      })
    )
    for (const method of ['terminal.stop', 'terminal.sleep']) {
      expect(mockApi.runtimeEnvironments.call).not.toHaveBeenCalledWith(
        expect.objectContaining({ method })
      )
    }
    const state = store.getState()
    expect(state.ptyIdsByTabId['tab-1']).toEqual(['remote:env-1@@terminal-2', 'terminal-1'])
    expect(unregisterPtyDataHandlers).toHaveBeenCalledWith(['remote:env-1@@terminal-1'])
    expect(unregisterPtyDataHandlers).not.toHaveBeenCalledWith(['terminal-1'])
    expect(state.suppressedPtyExitIds['remote:env-1@@terminal-1']).toBe(true)
    expect(state.suppressedPtyExitIds['remote:runtime-1@@terminal-1']).toBeUndefined()
    expect(state.suppressedPtyExitIds['terminal-1']).toBeUndefined()
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
  })

  it('rolls back target suppressions when target-only runtime stop fails', async () => {
    const ptyIds = ['remote:env-1@@terminal-1', 'remote:env-1@@terminal-2']
    const store = seedRuntimeSplit(ptyIds)
    answerRuntimeRpc(mockApi, ({ method }) =>
      method === 'terminal.stopExact'
        ? {
            stoppedPtyIds: ['terminal-1'],
            livePtyIds: ['terminal-1', 'terminal-2'],
            postStopVerified: false,
            postStopFailure: 'target_still_live'
          }
        : undefined
    )
    reportFinished(store)

    await expect(hibernate(store, 'remote:env-1@@terminal-1', 'terminal-1')).rejects.toThrow(
      'target_still_live'
    )

    const state = store.getState()
    expect(state.ptyIdsByTabId['tab-1']).toEqual([
      'remote:env-1@@terminal-1',
      'remote:env-1@@terminal-2'
    ])
    expect(state.suppressedPtyExitIds['remote:env-1@@terminal-1']).toBeUndefined()
    expect(state.suppressedPtyExitIds['terminal-1']).toBeUndefined()
    // Why: done resumable agent keeps its origin:'live' anchor (#9454); a failed target-only stop rolls back to it, not undefined, and never commits worktree-sleep.
    expect(state.sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject(
      liveResumeAnchor('target-session')
    )
    expect(state.agentStatusByPaneKey[PANE_KEY]).toBeDefined()
  })

  it('clears stale relay wake hints when pane hibernation leaves no live PTYs in the tab', async () => {
    const ptyId = 'ssh:ssh-1@@pty-agent'
    const store = seedSinglePane(ptyId, {
      state: { lastKnownRelayPtyIdByTabId: { 'tab-1': ptyId } }
    })
    reportFinished(store)

    await hibernate(store, ptyId)

    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([])
    expect(store.getState().lastKnownRelayPtyIdByTabId['tab-1']).toBeUndefined()
  })

  it('does not retain stale completion evidence when pane status changes during hibernation', async () => {
    const store = seedSinglePane()
    mockApi.pty.kill.mockImplementationOnce(async () => {
      reportAgent(store, PANE_KEY, {
        state: 'working',
        prompt: 'still running',
        at: 3000,
        session: 'target-session'
      })
    })
    reportAgent(store, PANE_KEY, {
      state: 'done',
      prompt: 'stale done',
      lastAssistantMessage: 'old done',
      at: 2000,
      startedAt: 1000,
      session: 'target-session'
    })

    await hibernate(store)

    expect(store.getState().agentStatusByPaneKey[PANE_KEY]).toBeUndefined()
    expect(store.getState().retainedAgentsByPaneKey[PANE_KEY]).toBeUndefined()
    expect(store.getState().retentionSuppressedPaneKeys[PANE_KEY]).toBe(true)
  })
})
