import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildStoreState,
  expectWorktreeRouting,
  FUTURE_LEAF_ID,
  FUTURE_PANE_KEY,
  futureTab,
  singleLeafLayout,
  statusEvent,
  type AgentStatusSetData,
  type StoreLike
} from './ipc-events-agent-status-store-test-fixtures'
import { mountAgentStatusBridge } from './ipc-events-agent-status-window-test-fixtures'

const NOTIFICATIONS_ON = {
  terminalFontSize: 13,
  notifications: { enabled: true, agentTaskComplete: true }
}
const NOTIFICATIONS_OFF = { terminalFontSize: 13, notifications: { enabled: false } }

function statusRow(state: 'working' | 'done', prompt: string, agentType: string) {
  return {
    state,
    prompt,
    agentType,
    updatedAt: 1_700_000_000_200,
    stateStartedAt: 1_700_000_000_000,
    paneKey: FUTURE_PANE_KEY,
    worktreeId: 'wt-1',
    stateHistory: []
  }
}

async function mountStatusStore(overrides: StoreLike) {
  const setAgentStatus = vi.fn()
  const updateTabTitle = vi.fn()
  const removeAgentStatus = vi.fn()
  const bridge = await mountAgentStatusBridge(
    buildStoreState({
      setAgentStatus,
      updateTabTitle,
      removeAgentStatus,
      workspaceSessionReady: true,
      settings: NOTIFICATIONS_ON,
      ...overrides
    })
  )
  return { ...bridge, setAgentStatus, updateTabTitle, removeAgentStatus }
}

describe('useIpcEvents agent status teardown and completion', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('does not send an out-of-order hook event to completion lifecycle tracking', async () => {
    const bridge = await mountStatusStore({
      tabsByWorktree: futureTab('Claude'),
      agentStatusByPaneKey: {
        [FUTURE_PANE_KEY]: {
          state: 'working',
          prompt: 'newer turn',
          agentType: 'claude',
          updatedAt: 1_700_000_000_500,
          stateStartedAt: 1_700_000_000_400
        }
      }
    })

    bridge.emit({
      ...statusEvent(1_700_000_000_300, {
        tabId: 'tab-future',
        worktreeId: 'wt-1',
        state: 'done',
        prompt: 'older turn'
      }),
      stateStartedAt: 1_700_000_000_200
    })

    expect(bridge.setAgentStatus).not.toHaveBeenCalled()
    expect(bridge.updateTabTitle).not.toHaveBeenCalled()
    expect(bridge.observeCompletion).not.toHaveBeenCalled()
  })

  it('keeps Codex done statuses on the completion path', async () => {
    const bridge = await mountStatusStore({ tabsByWorktree: futureTab('Codex') })

    bridge.emit({
      ...statusEvent(1_700_000_000_500, {
        tabId: 'tab-future',
        worktreeId: 'wt-1',
        state: 'done',
        prompt: 'codex task',
        agentType: 'codex',
        lastAssistantMessage: 'Done.'
      }),
      stateStartedAt: 1_699_999_999_500
    })

    expect(bridge.setAgentStatus).toHaveBeenCalledTimes(1)
    expect(bridge.observeCompletion).toHaveBeenCalledTimes(1)
    expect(bridge.observeCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: FUTURE_PANE_KEY,
        worktreeId: 'wt-1',
        payload: expect.objectContaining({ state: 'done', agentType: 'codex' })
      })
    )
  })

  it('forwards turnCompletedAt through the agent-status IPC whitelist', async () => {
    const bridge = await mountStatusStore({ tabsByWorktree: futureTab('Claude') })

    bridge.emit({
      ...statusEvent(1_700_000_005_000, {
        tabId: 'tab-future',
        worktreeId: 'wt-1',
        prompt: 'review the PR',
        lastAssistantMessage: 'Which cells need hand-verification?',
        turnCompletedAt: 1_700_000_005_000
      }),
      stateStartedAt: 1_700_000_000_000
    })

    expect(bridge.observeCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: FUTURE_PANE_KEY,
        worktreeId: 'wt-1',
        payload: expect.objectContaining({
          state: 'working',
          agentType: 'claude',
          turnCompletedAt: 1_700_000_005_000,
          lastAssistantMessage: 'Which cells need hand-verification?'
        })
      })
    )
  })

  it('keeps a Codex permission attention row actionable', async () => {
    const bridge = await mountStatusStore({
      tabsByWorktree: futureTab('Codex'),
      terminalLayoutsByTabId: singleLeafLayout('tab-future', FUTURE_LEAF_ID)
    })

    bridge.emit({
      ...statusEvent(1_700_000_000_400, {
        tabId: 'tab-future',
        worktreeId: 'wt-1',
        state: 'waiting',
        prompt: 'manual permission',
        agentType: 'codex'
      }),
      stateStartedAt: 1_699_999_999_400
    })

    expect(bridge.setAgentStatus).toHaveBeenCalledTimes(1)
    expect(bridge.setAgentStatus).toHaveBeenCalledWith(
      FUTURE_PANE_KEY,
      expect.objectContaining({
        state: 'waiting',
        prompt: 'manual permission',
        agentType: 'codex'
      }),
      'Codex - action required',
      { updatedAt: 1_700_000_000_400, stateStartedAt: 1_699_999_999_400 },
      expectWorktreeRouting('wt-1'),
      undefined
    )
    expect(bridge.updateTabTitle).toHaveBeenCalledWith('tab-future', 'Codex - action required')
    expect(bridge.observeCompletion).toHaveBeenCalledTimes(1)
  })

  it('drops late push events for a recently closed terminal tab', async () => {
    const bridge = await mountStatusStore({
      settings: NOTIFICATIONS_OFF,
      // The tab still resolves, so only the closed-tab guard can drop the event.
      tabsByWorktree: futureTab('Codex'),
      recentlyClosedAgentStatusTabIds: { 'tab-future': true }
    })

    bridge.emit(
      statusEvent(1_700_000_000_200, {
        state: 'done',
        prompt: 'late completion',
        agentType: 'codex'
      })
    )

    expect(bridge.setAgentStatus).not.toHaveBeenCalled()
  })

  it('clears a worktree-attributed live row when main reports pane teardown', async () => {
    const bridge = await mountStatusStore({
      settings: NOTIFICATIONS_OFF,
      repos: [{ id: 'repo-1', connectionId: null }],
      worktreesByRepo: { 'repo-1': [{ id: 'wt-1', repoId: 'repo-1' }] },
      tabsByWorktree: { 'wt-1': [] },
      agentStatusByPaneKey: {
        [FUTURE_PANE_KEY]: statusRow('working', 'hidden worker', 'codex')
      }
    })

    bridge.emit({
      ...statusEvent(1_700_000_000_200, {
        prompt: 'hidden worker',
        agentType: 'codex',
        worktreeId: 'wt-1',
        orchestration: { parentPaneKey: 'parent-tab:11111111-1111-4111-8111-111111111111' }
      }),
      stateStartedAt: 1_700_000_000_000
    })

    expect(bridge.setAgentStatus).toHaveBeenCalledTimes(1)
    expect(bridge.setAgentStatus).toHaveBeenCalledWith(
      FUTURE_PANE_KEY,
      expect.objectContaining({ state: 'working', prompt: 'hidden worker', agentType: 'codex' }),
      undefined,
      { updatedAt: 1_700_000_000_200, stateStartedAt: 1_700_000_000_000 },
      expectWorktreeRouting('wt-1'),
      undefined
    )

    bridge.clear({ paneKey: FUTURE_PANE_KEY })

    expect(bridge.removeAgentStatus).toHaveBeenCalledTimes(1)
    expect(bridge.removeAgentStatus).toHaveBeenCalledWith(FUTURE_PANE_KEY)
  })

  it('keeps a completed worktree-attributed row when main reports pane teardown', async () => {
    const bridge = await mountStatusStore({
      agentStatusByPaneKey: { [FUTURE_PANE_KEY]: statusRow('done', 'hidden worker', 'codex') }
    })

    bridge.clear({ paneKey: FUTURE_PANE_KEY })

    expect(bridge.removeAgentStatus).not.toHaveBeenCalled()
  })

  it('blocks cleared snapshots across remount and accepts newer reconnect replay', async () => {
    let resolveOldSnapshot!: (entries: AgentStatusSetData[]) => void
    let resolveCurrentSnapshot!: (entries: AgentStatusSetData[]) => void
    const oldSnapshot = new Promise<AgentStatusSetData[]>((resolve) => {
      resolveOldSnapshot = resolve
    })
    const currentSnapshot = new Promise<AgentStatusSetData[]>((resolve) => {
      resolveCurrentSnapshot = resolve
    })
    const setAgentStatus = vi.fn()
    const clearTransientAgentStatuses = vi.fn()
    const bridge = await mountAgentStatusBridge(
      buildStoreState({
        setAgentStatus,
        clearTransientAgentStatuses,
        workspaceSessionReady: true,
        settings: NOTIFICATIONS_OFF,
        repos: [{ id: 'repo-1', connectionId: 'ssh-a' }],
        worktreesByRepo: { 'repo-1': [{ id: 'wt-1', repoId: 'repo-1' }] },
        tabsByWorktree: futureTab('Remote agent'),
        terminalLayoutsByTabId: singleLeafLayout('tab-future', FUTURE_LEAF_ID)
      }),
      {
        getSnapshot: vi.fn().mockReturnValueOnce(oldSnapshot).mockReturnValueOnce(currentSnapshot)
      }
    )
    bridge.unmount()
    bridge.mountAgain()
    await Promise.resolve()

    // SAFETY: an older main can send null on this channel, which the payload type rules out.
    expect(() => bridge.clear(null as never)).not.toThrow()
    expect(clearTransientAgentStatuses).not.toHaveBeenCalled()

    bridge.clear({ transient: true, connectionId: 'ssh-a', clearedAt: 100 })
    const remoteEvent = (receivedAt: number, prompt: string): AgentStatusSetData =>
      statusEvent(receivedAt, {
        prompt,
        agentType: 'codex',
        worktreeId: 'wt-1',
        connectionId: 'ssh-a'
      })
    const staleEntry = { ...remoteEvent(100, 'stale snapshot'), stateStartedAt: 90 }
    resolveOldSnapshot([staleEntry])
    resolveCurrentSnapshot([staleEntry])
    await Promise.resolve()
    await Promise.resolve()

    expect(clearTransientAgentStatuses).toHaveBeenCalledWith('ssh-a', 100)
    expect(setAgentStatus).not.toHaveBeenCalled()

    bridge.emit(remoteEvent(101, 'replayed'))

    expect(setAgentStatus).toHaveBeenCalledOnce()
    expect(setAgentStatus).toHaveBeenCalledWith(
      FUTURE_PANE_KEY,
      expect.objectContaining({ prompt: 'replayed' }),
      'Remote agent',
      { updatedAt: 101, stateStartedAt: 101 },
      expect.objectContaining({ worktreeId: 'wt-1', connectionId: 'ssh-a' }),
      undefined
    )
  })
})
