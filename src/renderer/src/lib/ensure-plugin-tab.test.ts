import { beforeEach, describe, expect, it, vi } from 'vitest'

type StubTab = { id: string; groupId: string; contentType: string; entityId: string }

const mockStoreState = vi.hoisted(() => {
  const activeGroupIdByWorktree: Record<string, string> = {}
  const groupsByWorktree: Record<string, { id: string }[]> = {}
  const unifiedTabsByWorktree: Record<string, StubTab[]> = {}
  return {
    activeGroupIdByWorktree,
    activeWorktreeId: 'wt-1',
    activateTab: vi.fn(),
    createUnifiedTab: vi.fn(),
    focusGroup: vi.fn(),
    getTab: vi.fn(),
    groupsByWorktree,
    setActiveTabType: vi.fn(),
    unifiedTabsByWorktree
  }
})

vi.mock('@/store', () => ({
  useAppStore: { getState: () => mockStoreState }
}))

const TAB_KEY = 'plugin:acme.hub/main'

describe('ensurePluginTab', () => {
  beforeEach(() => {
    mockStoreState.activeGroupIdByWorktree = { 'wt-1': 'group-1', 'wt-2': 'group-2' }
    mockStoreState.activeWorktreeId = 'wt-1'
    mockStoreState.groupsByWorktree = { 'wt-1': [{ id: 'group-1' }], 'wt-2': [{ id: 'group-2' }] }
    mockStoreState.unifiedTabsByWorktree = {}
    for (const fn of [
      mockStoreState.activateTab,
      mockStoreState.createUnifiedTab,
      mockStoreState.focusGroup,
      mockStoreState.getTab,
      mockStoreState.setActiveTabType
    ]) {
      fn.mockReset()
    }
  })

  it('focuses the existing tab for the same panel instead of opening a second one', async () => {
    mockStoreState.unifiedTabsByWorktree = {
      'wt-1': [{ id: 'tab-1', groupId: 'group-1', contentType: 'plugin', entityId: TAB_KEY }]
    }
    const { ensurePluginTab } = await import('./ensure-plugin-tab')

    expect(ensurePluginTab('wt-1', TAB_KEY)).toBe('tab-1')

    expect(mockStoreState.createUnifiedTab).not.toHaveBeenCalled()
    expect(mockStoreState.activateTab).toHaveBeenCalledWith('tab-1')
    expect(mockStoreState.focusGroup).toHaveBeenCalledWith('wt-1', 'group-1')
    expect(mockStoreState.setActiveTabType).toHaveBeenCalledWith('plugin', 'wt-1')
  })

  it('opens a tab per workspace, keyed by the panel tab key', async () => {
    mockStoreState.unifiedTabsByWorktree = {
      'wt-1': [{ id: 'tab-1', groupId: 'group-1', contentType: 'plugin', entityId: TAB_KEY }]
    }
    const { ensurePluginTab } = await import('./ensure-plugin-tab')

    const tabId = ensurePluginTab('wt-2', TAB_KEY)

    expect(mockStoreState.createUnifiedTab).toHaveBeenCalledWith(
      'wt-2',
      'plugin',
      expect.objectContaining({ id: tabId, entityId: TAB_KEY, targetGroupId: 'group-2' })
    )
    expect(mockStoreState.setActiveTabType).toHaveBeenCalledWith('plugin', 'wt-2')
  })

  it('opens a separate tab for a different panel in the same workspace', async () => {
    mockStoreState.unifiedTabsByWorktree = {
      'wt-1': [{ id: 'tab-1', groupId: 'group-1', contentType: 'plugin', entityId: TAB_KEY }]
    }
    const { ensurePluginTab } = await import('./ensure-plugin-tab')

    ensurePluginTab('wt-1', 'plugin:acme.hub/other')

    expect(mockStoreState.createUnifiedTab).toHaveBeenCalledTimes(1)
  })
})
