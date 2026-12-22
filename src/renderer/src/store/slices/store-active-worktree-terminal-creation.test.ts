import { describe, it, expect, vi, beforeEach } from 'vitest'
import type * as AgentStatusModule from '@/lib/agent-status'
import { createTestStore, makeTab, makeWorktree, seedStore } from './store-test-helpers'
import { getOrphanTerminalIds } from './terminal-orphan-helpers'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'

const mockUnregisterPtyDataHandlers = vi.hoisted(() => vi.fn<() => unknown[]>(() => []))
const mockRestorePtyDataHandlersAfterFailedShutdown = vi.hoisted(() => vi.fn())

// Mock sonner (imported by repos.ts)
vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}))

vi.mock('@/components/terminal-pane/pty-dispatcher', () => ({
  restorePtyDataHandlersAfterFailedShutdown: mockRestorePtyDataHandlersAfterFailedShutdown,
  unregisterPtyDataHandlers: mockUnregisterPtyDataHandlers
}))

// Mock agent-status (imported by terminal-helpers)
vi.mock('@/lib/agent-status', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentStatusModule>()
  return {
    ...actual,
    detectAgentStatusFromTitle: vi.fn().mockReturnValue(null)
  }
})

const mockApi = createStoreCascadesMockApi()

describe('setActiveWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.worktrees.updateMeta.mockResolvedValue({})
  })

  it('creates a root tab group when the first terminal opens in a worktree', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt1'

    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', path: '/path/wt1' })]
      },
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      unifiedTabsByWorktree: {}
    })

    const terminal = store.getState().createTab(wt)
    const state = store.getState()
    const groups = state.groupsByWorktree[wt] ?? []
    const unifiedTabs = state.unifiedTabsByWorktree[wt] ?? []

    expect(groups).toHaveLength(1)
    expect(state.activeGroupIdByWorktree[wt]).toBe(groups[0].id)
    expect(state.layoutByWorktree[wt]).toEqual({ type: 'leaf', groupId: groups[0].id })
    expect(unifiedTabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: terminal.id,
          entityId: terminal.id,
          worktreeId: wt,
          groupId: groups[0].id,
          contentType: 'terminal'
        })
      ])
    )
    expect(groups[0].activeTabId).toBe(terminal.id)
    expect(groups[0].tabOrder).toEqual([terminal.id])
  })

  it('moves live PTY ownership when detaching a primary pane to a tab', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt1'
    const sourceTabId = 'tab-source'
    const targetTabId = 'tab-target'

    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', path: '/path/wt1' })]
      },
      tabsByWorktree: {
        [wt]: [
          makeTab({ id: sourceTabId, worktreeId: wt, ptyId: 'pty-detached' }),
          makeTab({ id: targetTabId, worktreeId: wt, ptyId: null })
        ]
      },
      ptyIdsByTabId: {
        [sourceTabId]: ['pty-detached', 'pty-survivor'],
        [targetTabId]: ['pty-detached']
      },
      lastKnownRelayPtyIdByTabId: {
        [sourceTabId]: 'pty-detached',
        [targetTabId]: 'pty-detached'
      }
    })

    store.getState().syncPaneDetachPtyOwnership({
      detachedLeafId: '11111111-1111-4111-8111-111111111111',
      detachedPtyId: 'pty-detached',
      sourceLayout: {
        root: { type: 'leaf', leafId: 'survivor-leaf' },
        activeLeafId: 'survivor-leaf',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'survivor-leaf': 'pty-survivor' }
      },
      sourceTabId,
      targetTabId
    })

    const state = store.getState()
    expect(state.ptyIdsByTabId[sourceTabId]).toEqual(['pty-survivor'])
    expect(state.ptyIdsByTabId[targetTabId]).toEqual(['pty-detached'])
    expect(state.lastKnownRelayPtyIdByTabId[sourceTabId]).toBe('pty-survivor')
    expect(state.lastKnownRelayPtyIdByTabId[targetTabId]).toBe('pty-detached')
    expect(state.tabsByWorktree[wt].find((tab) => tab.id === sourceTabId)?.ptyId).toBe(
      'pty-survivor'
    )
    expect(state.tabsByWorktree[wt].find((tab) => tab.id === targetTabId)?.ptyId).toBe(
      'pty-detached'
    )
  })

  // Regression for #9911: a split SSH tab's single relay slot points at the
  // last-bound pane; when it exits, clearTabPtyId must promote a surviving pane
  // instead of clearing, or a later relay-drop bulk-clear leaves the survivor
  // visible only in the layout leaf map and the orphan sweep deletes the live tab.
  it('promotes a surviving pane into the relay slot so a split tab is not orphaned after a relay drop', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt1'
    const tabId = 'tab-split'

    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', path: '/path/wt1' })]
      },
      tabsByWorktree: { [wt]: [makeTab({ id: tabId, worktreeId: wt, ptyId: 'pty-B' })] },
      ptyIdsByTabId: { [tabId]: ['pty-A', 'pty-B'] },
      // Newest-bound pane B owns the single relay slot.
      lastKnownRelayPtyIdByTabId: { [tabId]: 'pty-B' },
      terminalLayoutsByTabId: {
        [tabId]: {
          root: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', leafId: 'leaf-a' },
            second: { type: 'leaf', leafId: 'leaf-b' }
          },
          activeLeafId: 'leaf-a',
          expandedLeafId: null,
          ptyIdsByLeafId: { 'leaf-a': 'pty-A', 'leaf-b': 'pty-B' }
        }
      },
      // The transiently-absent unified entry is the condition #9911 recovers from.
      unifiedTabsByWorktree: { [wt]: [] }
    })

    // Pane B (the relay-slot owner) exits: the slot must fall back to survivor A.
    store.getState().clearTabPtyId(tabId, 'pty-B')
    expect(store.getState().ptyIdsByTabId[tabId]).toEqual(['pty-A'])
    expect(store.getState().lastKnownRelayPtyIdByTabId[tabId]).toBe('pty-A')

    // Relay drop bulk-clears the row + live index but preserves the relay slot.
    store.getState().clearTabPtyId(tabId)
    const state = store.getState()
    expect(state.ptyIdsByTabId[tabId]).toEqual([])
    expect(state.tabsByWorktree[wt][0].ptyId).toBeNull()
    expect(state.lastKnownRelayPtyIdByTabId[tabId]).toBe('pty-A')
    // Survivor A is still reconnectable, so the sweep must not delete the tab.
    expect(getOrphanTerminalIds(state, wt)).not.toContain(tabId)
  })

  it('stores trimmed quick command labels on terminal and unified tabs', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt1'

    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', path: '/path/wt1' })]
      }
    })

    const labeled = store
      .getState()
      .createTab(wt, undefined, undefined, { quickCommandLabel: '  Run tests  ' })
    const unlabeled = store
      .getState()
      .createTab(wt, undefined, undefined, { quickCommandLabel: '   ' })
    const state = store.getState()

    expect(state.tabsByWorktree[wt].find((tab) => tab.id === labeled.id)?.quickCommandLabel).toBe(
      'Run tests'
    )
    expect(
      state.unifiedTabsByWorktree[wt].find((tab) => tab.entityId === labeled.id)?.quickCommandLabel
    ).toBe('Run tests')
    expect(state.tabsByWorktree[wt].find((tab) => tab.id === unlabeled.id)).not.toHaveProperty(
      'quickCommandLabel'
    )
  })

  it('stores terminal startup cwd exactly and omits empty values', () => {
    const store = createTestStore()
    const wt = 'repo1::/path/wt1'

    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: wt, repoId: 'repo1', path: '/path/wt1' })]
      }
    })

    const nested = store
      .getState()
      .createTab(wt, undefined, undefined, { startupCwd: '/path/wt1/packages/app ' })
    const empty = store.getState().createTab(wt, undefined, undefined, { startupCwd: '' })
    const state = store.getState()

    expect(state.tabsByWorktree[wt].find((tab) => tab.id === nested.id)?.startupCwd).toBe(
      '/path/wt1/packages/app '
    )
    expect(state.tabsByWorktree[wt].find((tab) => tab.id === empty.id)).not.toHaveProperty(
      'startupCwd'
    )
  })

  it('drops explicit local shell selections for SSH terminal tabs', () => {
    const store = createTestStore()
    const wt = 'remote-repo::/path/wt1'

    seedStore(store, {
      repos: [
        {
          id: 'remote-repo',
          path: '/remote/repo',
          displayName: 'Remote Repo',
          badgeColor: '#000',
          addedAt: 0,
          connectionId: 'ssh-1'
        }
      ],
      sshConnectionStates: new Map([
        [
          'ssh-1',
          {
            targetId: 'ssh-1',
            status: 'connected',
            error: null,
            reconnectAttempt: 0,
            remotePlatform: 'linux'
          }
        ]
      ]),
      worktreesByRepo: {
        'remote-repo': [makeWorktree({ id: wt, repoId: 'remote-repo', path: '/path/wt1' })]
      }
    })

    const terminal = store.getState().createTab(wt, undefined, 'zsh')
    expect(terminal.shellOverride).toBeUndefined()
  })
})
