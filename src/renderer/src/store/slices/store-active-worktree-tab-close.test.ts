import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import './store-pty-dispatcher-mock-fixture'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { createTestStore, makeOpenFile } from './store-test-helpers'
import {
  WT1,
  WT2,
  browserRow,
  seedWorktrees,
  singleGroup,
  terminalRows,
  viewOf
} from './store-workspace-scenario-fixture'
import type { AppState } from '../types'

const mockApi = createStoreCascadesMockApi()

function seedWorkspace(state: Partial<AppState> = {}, worktreeIds = [WT1]) {
  const store = createTestStore()
  seedWorktrees(store, worktreeIds, state)
  return store
}

/** `WT1` with one browser row and it remembered as the active browser tab. */
const oneBrowserTab = () => ({
  browserTabsByWorktree: { [WT1]: [browserRow('browser-1', WT1)] },
  activeBrowserTabIdByWorktree: { [WT1]: 'browser-1' },
  activeTabTypeByWorktree: { [WT1]: 'browser' as const }
})

const terminalPerWorktree = () => ({
  activeWorktreeId: WT1,
  activeTabType: 'terminal' as const,
  tabsByWorktree: {
    [WT1]: terminalRows(WT1, 'terminal-1'),
    [WT2]: terminalRows(WT2, 'terminal-2')
  }
})

const oneTerminalShowing = () => ({
  activeWorktreeId: WT1,
  activeTabType: 'terminal' as const,
  tabsByWorktree: { [WT1]: terminalRows(WT1, 'terminal-1') }
})

type Store = ReturnType<typeof createTestStore>

const openBrowser = (store: Store, url: string, worktreeId = WT1, activate?: boolean) =>
  store
    .getState()
    .createBrowserTab(worktreeId, url, activate === undefined ? undefined : { activate })

const terminalViewOf = (store: Store, tabId: string) =>
  store
    .getState()
    .unifiedTabsByWorktree[WT1]?.find(
      (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
    )

/** A new terminal renamed by a live agent. */
function renamedByAgent() {
  const store = seedWorkspace()
  const first = store.getState().createTab(WT1)
  store.getState().updateTabTitle(first.id, 'Claude Code')
  return { store, first }
}

describe('setActiveWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.worktrees.updateMeta.mockResolvedValue({})
  })

  // Why: a stale unread flag on a closed tab renders a bell the user can never dismiss, since the tab is gone.
  it('drops unreadTerminalTabs for a closed tab', () => {
    const store = seedWorkspace()
    const closing = store.getState().createTab(WT1)
    const surviving = store.getState().createTab(WT1)
    // Seed directly: mark actions refuse the active tab, but this test targets closeTab's cleanup, not the guards.
    store.setState({ unreadTerminalTabs: { [closing.id]: true, [surviving.id]: true } })

    store.getState().closeTab(closing.id)

    expect(store.getState().unreadTerminalTabs[closing.id]).toBeUndefined()
    expect(store.getState().unreadTerminalTabs[surviving.id]).toBe(true)
  })

  // Why: focus events that normally clear unread never arrive for dead PTYs, so the shutdown path must drop the flags itself.
  it('drops unread flags for every tab in a shutdown worktree', async () => {
    const store = seedWorkspace()
    const tabA = store.getState().createTab(WT1)
    const tabB = store.getState().createTab(WT1)
    store.setState({ unreadTerminalTabs: { [tabA.id]: true, [tabB.id]: true } })

    await store.getState().shutdownWorktreeTerminals(WT1)

    expect(store.getState().unreadTerminalTabs[tabA.id]).toBeUndefined()
    expect(store.getState().unreadTerminalTabs[tabB.id]).toBeUndefined()
  })

  // Why: browser-state mutations belong to shutdownWorktreeBrowsers only (design §1.3); reintroducing them here races both thunks.
  it('leaves browser state untouched when shutting down terminals', async () => {
    const store = seedWorkspace({
      activeWorktreeId: WT1,
      activeBrowserTabId: 'browser-1',
      activeTabType: 'browser',
      ...oneBrowserTab()
    })

    await store.getState().shutdownWorktreeTerminals(WT1)

    const s = store.getState()
    expect(s.browserTabsByWorktree[WT1]).toBeDefined()
    expect(s.activeBrowserTabIdByWorktree[WT1]).toBe('browser-1')
    expect(s.activeBrowserTabId).toBe('browser-1')
    expect(s.activeTabType).toBe('browser')
  })

  it('returns to the landing state when closing the last terminal tab in the active worktree', () => {
    const store = seedWorkspace({
      activeWorktreeId: WT1,
      activeTabId: 'tab-1',
      activeTabType: 'terminal',
      activeTabIdByWorktree: { [WT1]: 'tab-1' },
      activeTabTypeByWorktree: { [WT1]: 'terminal' },
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'tab-1') },
      ...singleGroup(WT1, [viewOf(WT1, 'group-1', 'unified-tab-1', 'tab-1')])
    })

    store.getState().closeTab('tab-1')

    const s = store.getState()
    expect(s.activeWorktreeId).toBeNull()
    expect(s.activeTabId).toBeNull()
    expect(s.tabsByWorktree[WT1]).toEqual([])
    expect(s.unifiedTabsByWorktree[WT1]).toEqual([])
  })

  it('keeps terminal numbering stable when a live agent renames an existing tab', () => {
    const { store, first } = renamedByAgent()

    const second = store.getState().createTab(WT1)

    expect(store.getState().tabsByWorktree[WT1]?.[0]).toMatchObject({
      id: first.id,
      title: 'Claude Code',
      defaultTitle: 'Terminal 1'
    })
    expect(second.title).toBe('Terminal 2')
    expect(second.defaultTitle).toBe('Terminal 2')
  })

  it('falls back to the stable terminal label when a live title clears', () => {
    const { store, first } = renamedByAgent()

    store.getState().updateTabTitle(first.id, '')

    expect(store.getState().tabsByWorktree[WT1]?.[0]).toMatchObject({
      id: first.id,
      title: 'Terminal 1',
      defaultTitle: 'Terminal 1'
    })
    expect(terminalViewOf(store, first.id)).toMatchObject({ label: 'Terminal 1' })
  })

  it('preserves terminal and unified tab map references when a live title repeats', () => {
    const { store, first } = renamedByAgent()
    const { tabsByWorktree, unifiedTabsByWorktree, sortEpoch } = store.getState()

    store.getState().updateTabTitle(first.id, 'Claude Code')

    expect(store.getState().tabsByWorktree).toBe(tabsByWorktree)
    expect(store.getState().unifiedTabsByWorktree).toBe(unifiedTabsByWorktree)
    expect(store.getState().sortEpoch).toBe(sortEpoch)
  })

  it('repairs a stale unified tab label when a live title repeats', () => {
    const { store, first } = renamedByAgent()
    const tabsByWorktree = store.getState().tabsByWorktree
    store.setState((state) => ({
      unifiedTabsByWorktree: {
        ...state.unifiedTabsByWorktree,
        [WT1]: state.unifiedTabsByWorktree[WT1].map((tab) =>
          tab.contentType === 'terminal' && tab.entityId === first.id
            ? { ...tab, label: 'stale' }
            : tab
        )
      }
    }))

    store.getState().updateTabTitle(first.id, 'Claude Code')

    expect(store.getState().tabsByWorktree).toBe(tabsByWorktree)
    expect(terminalViewOf(store, first.id)?.label).toBe('Claude Code')
  })

  it('clears stale background browser tab type when closing the last browser tab', () => {
    const store = seedWorkspace({
      activeWorktreeId: null,
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'terminal-1') },
      ...oneBrowserTab()
    })

    store.getState().closeBrowserTab('browser-1')

    expect(store.getState().activeTabTypeByWorktree[WT1]).toBe('terminal')
    expect(store.getState().activeBrowserTabIdByWorktree[WT1]).toBeNull()
  })

  it('falls back to editor globally when closing the last active browser tab in a worktree with files', () => {
    const fileId = '/path/wt1/src/index.ts'
    const store = seedWorkspace({
      activeWorktreeId: WT1,
      activeTabType: 'browser',
      openFiles: [makeOpenFile({ id: fileId, worktreeId: WT1, filePath: fileId })],
      activeFileId: fileId,
      activeFileIdByWorktree: { [WT1]: fileId },
      activeBrowserTabId: 'browser-1',
      ...oneBrowserTab()
    })

    store.getState().closeBrowserTab('browser-1')

    const s = store.getState()
    expect(s.activeTabType).toBe('editor')
    expect(s.activeTabTypeByWorktree[WT1]).toBe('editor')
    expect(s.activeFileId).toBe(fileId)
  })

  it('does not switch the global surface when creating a browser tab for a background worktree', () => {
    const store = seedWorkspace(terminalPerWorktree(), [WT1, WT2])

    const browserTab = openBrowser(store, 'https://example.com', WT2, true)

    const s = store.getState()
    expect(s.activeTabType).toBe('terminal')
    expect(s.activeTabTypeByWorktree[WT2]).toBe('browser')
    expect(s.activeBrowserTabIdByWorktree[WT2]).toBe(browserTab.id)
  })

  it('uses unified MRU selection when closing an active browser tab', () => {
    const store = seedWorkspace({ activeWorktreeId: WT1 })
    const previous = openBrowser(store, 'https://previous.example.com')
    openBrowser(store, 'https://neighbor.example.com')
    const closing = openBrowser(store, 'https://closing.example.com')
    store.getState().setActiveBrowserTab(previous.id)
    store.getState().setActiveBrowserTab(closing.id)

    store.getState().closeBrowserTab(closing.id)

    expect(store.getState().activeBrowserTabId).toBe(previous.id)
    expect(store.getState().activeBrowserTabIdByWorktree[WT1]).toBe(previous.id)
  })

  it('keeps the unified MRU target when closing the last browser tab', () => {
    const store = seedWorkspace({ activeWorktreeId: WT1 })
    store.getState().createTab(WT1)
    const previous = store.getState().createTab(WT1)
    const closing = openBrowser(store, 'https://closing.example.com')

    store.getState().closeBrowserTab(closing.id)

    expect(store.getState().activeTabId).toBe(previous.id)
    expect(store.getState().activeTabType).toBe('terminal')
  })

  it('keeps a valid browser target for an inactive worktree after close', () => {
    const store = seedWorkspace({ activeWorktreeId: WT1 }, [WT1, WT2])
    const previous = openBrowser(store, 'https://previous.example.com', WT2, false)
    const closing = openBrowser(store, 'https://closing.example.com', WT2, false)
    store.setState({ activeBrowserTabIdByWorktree: { [WT2]: closing.id } })

    store.getState().closeBrowserTab(closing.id)

    expect(store.getState().activeBrowserTabIdByWorktree[WT2]).toBe(previous.id)
  })

  it('keeps the global browser target when closing a legacy tab without a unified wrapper', () => {
    const store = seedWorkspace({ activeWorktreeId: WT1 })
    const previous = openBrowser(store, 'https://previous.example.com', WT1, false)
    const closing = openBrowser(store, 'https://closing.example.com', WT1, false)
    store.setState({
      unifiedTabsByWorktree: {},
      activeBrowserTabId: closing.id,
      activeBrowserTabIdByWorktree: { [WT1]: closing.id }
    })

    store.getState().closeBrowserTab(closing.id)

    expect(store.getState().activeBrowserTabId).toBe(previous.id)
  })

  it('queues and consumes a one-shot address-bar focus request for a fresh blank browser tab', () => {
    const store = seedWorkspace(oneTerminalShowing())

    const browserTab = openBrowser(store, 'about:blank', WT1, true)

    expect(store.getState().pendingAddressBarFocusByTabId[browserTab.id]).toBe(true)
    expect(store.getState().consumeAddressBarFocusRequest(browserTab.id)).toBe(true)
    expect(store.getState().consumeAddressBarFocusRequest(browserTab.id)).toBe(false)
  })

  it('does not queue address-bar focus for background or already-navigated browser tabs', () => {
    const store = seedWorkspace(terminalPerWorktree(), [WT1, WT2])

    const background = openBrowser(store, 'about:blank', WT2, true)
    const navigated = openBrowser(store, 'https://example.com', WT1, true)

    expect(store.getState().pendingAddressBarFocusByTabId[background.id]).toBeUndefined()
    expect(store.getState().pendingAddressBarFocusByTabId[navigated.id]).toBeUndefined()
  })

  it('drops a pending address-bar focus request when the new browser tab closes before mount', () => {
    const store = seedWorkspace(oneTerminalShowing())
    const browserTab = openBrowser(store, 'about:blank', WT1, true)
    expect(store.getState().pendingAddressBarFocusByTabId[browserTab.id]).toBe(true)

    store.getState().closeBrowserTab(browserTab.id)

    expect(store.getState().pendingAddressBarFocusByTabId[browserTab.id]).toBeUndefined()
  })
})
