import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import { createStoreSessionMockApi } from './store-session-test-harness'
import { bootStore } from './store-session-hydration-fixture'
import { makeLayout, makeTab } from './store-test-helpers'
import { WT1, WT2, terminalRows } from './store-workspace-scenario-fixture'

const mockApi = createStoreSessionMockApi()

describe('removeProject cascade', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.repos.removeForHost.mockResolvedValue(undefined)
    mockApi.pty.kill.mockResolvedValue(undefined)
  })

  it('cleans up all associated worktrees, tabs, ptys, and filter state', async () => {
    const store = bootStore([WT1, WT2], {
      activeRepoId: 'repo1',
      filterRepoIds: ['repo1'],
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'tab1'), [WT2]: terminalRows(WT2, 'tab2') },
      ptyIdsByTabId: { tab1: ['pty1'], tab2: ['pty2'] },
      suppressedPtyExitIds: { pty1: true, pty2: true },
      pendingPaneAccountRestarts: { pty1: 'codex', pty2: 'codex' },
      terminalLayoutsByTabId: { tab1: makeLayout(), tab2: makeLayout() },
      activeTabId: 'tab1'
    })

    await store.getState().removeProject('repo1', { hostId: 'local' })
    const s = store.getState()

    expect(s.repos).toEqual([])
    expect(s.activeRepoId).toBeNull()
    expect(s.filterRepoIds).not.toContain('repo1')
    expect(s.worktreesByRepo['repo1']).toBeUndefined()
    expect(s.tabsByWorktree[WT1]).toBeUndefined()
    expect(s.tabsByWorktree[WT2]).toBeUndefined()
    expect(s.activeTabId).toBeNull()
    for (const [tabId, ptyId] of [
      ['tab1', 'pty1'],
      ['tab2', 'pty2']
    ]) {
      expect(s.ptyIdsByTabId[tabId]).toBeUndefined()
      expect(s.terminalLayoutsByTabId[tabId]).toBeUndefined()
      expect(mockApi.pty.kill).toHaveBeenCalledWith(ptyId)
      // Tabs are gone before async exit events fire, so retaining one-shot guards would leak ephemeral PTY ids.
      expect(s.suppressedPtyExitIds[ptyId]).toBeUndefined()
      expect(s.pendingPaneAccountRestarts[ptyId]).toBeUndefined()

      store.getState().clearTabPtyId(tabId, ptyId)

      // Why: exit IPC can arrive after repo purge but before the pane unmounts; a late exit must not recreate an index for an ownerless tab.
      expect(store.getState().ptyIdsByTabId[tabId]).toBeUndefined()
    }
  })
})

describe('restartCodexTabs', () => {
  it('queues pane-scoped codex restarts without remounting the whole tab', () => {
    const store = bootStore([WT1], {
      tabsByWorktree: {
        [WT1]: [makeTab({ id: 'tab1', worktreeId: WT1, title: 'codex', generation: 2 })]
      },
      ptyIdsByTabId: { tab1: ['pty-a', 'pty-b'] },
      pendingStartupByTabId: {}
    })

    store.getState().queuePaneAccountRestarts(['pty-b'], 'codex')
    const state = store.getState()

    expect(state.pendingPaneAccountRestarts).toEqual({ 'pty-b': 'codex' })
    expect(state.pendingStartupByTabId).toEqual({})
    expect(state.suppressedPtyExitIds).toEqual({})
    expect(state.tabsByWorktree[WT1][0].generation).toBe(2)
  })
})
