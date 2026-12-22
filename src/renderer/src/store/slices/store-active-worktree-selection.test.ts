import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import './store-pty-dispatcher-mock-fixture'
import { installAttentionScreen } from './workspace-attention/workspace-unread-characterization-fixture'
import { buildWorktreeComparator } from '../../../../shared/sidebar-list/smart-sort'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { createTestStore, makeOpenFile, makeTab, seedStore } from './store-test-helpers'
import {
  WT1,
  WT2,
  browserRow,
  groupOf,
  seedWorktrees,
  singleGroup,
  terminalRows,
  viewOf,
  worktreeAt
} from './store-workspace-scenario-fixture'

const mockApi = createStoreCascadesMockApi()
const WT3 = 'repo1::/path/wt3'

const noGitHubRefresh = () => ({
  refreshGitHubForWorktree: vi.fn(),
  refreshGitHubForWorktreeIfStale: vi.fn()
})

describe('setActiveWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.worktrees.updateMeta.mockResolvedValue({})
  })

  function seedOne(overrides: Parameters<typeof worktreeAt>[1]) {
    const store = createTestStore()
    seedStore(store, {
      worktreesByRepo: { repo1: [worktreeAt(WT1, overrides)] },
      ...noGitHubRefresh()
    })
    return store
  }

  it('does not rewrite sortOrder when selecting a worktree', () => {
    const lastActivityAt = 123456
    const store = seedOne({ sortOrder: 123, lastActivityAt, isUnread: false })

    store.getState().setActiveWorktree(WT1)

    const worktree = store.getState().worktreesByRepo.repo1[0]
    expect(worktree.sortOrder).toBe(123)
    expect(worktree.lastActivityAt).toBe(lastActivityAt)
    // Why: selecting a worktree must not manufacture smart-sort activity; ordering comes from real work, not focus.
    expect(mockApi.worktrees.updateMeta).not.toHaveBeenCalled()
  })

  it('reads the flag of a selected workspace on screen without manufacturing smart-sort activity', () => {
    const lastActivityAt = 123456
    const store = seedOne({ isUnread: true, lastActivityAt })

    installAttentionScreen(store, true)
    store.getState().setActiveWorktree(WT1)

    const worktree = store.getState().worktreesByRepo.repo1[0]
    expect(worktree.isUnread).toBe(false)
    expect(worktree.lastActivityAt).toBe(lastActivityAt)
    expect(mockApi.worktrees.updateMeta).toHaveBeenCalledWith({
      worktreeId: WT1,
      updates: { isUnread: false }
    })
  })

  it('does not change smart-sort rank after selection when a background event bumps sortEpoch', () => {
    const store = createTestStore()
    const focusedId = 'repo1::/path/focused'
    const backgroundId = 'repo1::/path/background'
    const now = new Date('2026-04-16T12:00:00.000Z').getTime()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          worktreeAt(focusedId, { displayName: 'Focused', lastActivityAt: now - 2 * 60_000 }),
          worktreeAt(backgroundId, { displayName: 'Background', lastActivityAt: now - 60_000 })
        ]
      },
      ...noGitHubRefresh()
    })

    store.getState().setActiveWorktree(focusedId)
    store.getState().bumpWorktreeActivity(backgroundId)

    const worktrees = [...store.getState().worktreesByRepo.repo1]
    const repoMap = new Map(store.getState().repos.map((repo) => [repo.id, repo]))
    worktrees.sort(buildWorktreeComparator('smart', repoMap, now, new Map()))
    expect(worktrees.map((worktree) => worktree.id)).toEqual([backgroundId, focusedId])
  })

  it('keeps the current right sidebar tab when switching worktrees', () => {
    const store = createTestStore()
    seedWorktrees(store, [WT1, WT2], {
      rightSidebarTab: 'checks',
      rightSidebarTabByWorktree: { [WT1]: 'search' as never, [WT2]: 'explorer' }
    })

    for (const worktreeId of [WT1, WT2, WT1]) {
      store.getState().setActiveWorktree(worktreeId)
      expect(store.getState().rightSidebarTab).toBe('checks')
    }
  })

  it('restores the Explorer files/search subview per worktree when switching', () => {
    const store = createTestStore()
    seedWorktrees(store, [WT1, WT2, WT3], {
      rightSidebarTab: 'explorer',
      rightSidebarExplorerView: 'search',
      rightSidebarExplorerViewByWorktree: { [WT1]: 'search', [WT2]: 'files' }
    })

    for (const [worktreeId, view] of [
      [WT1, 'search'],
      [WT2, 'files'],
      [WT3, 'files'],
      [WT1, 'search']
    ]) {
      store.getState().setActiveWorktree(worktreeId)
      expect(store.getState().rightSidebarExplorerView).toBe(view)
    }
  })

  it('does not reset the right sidebar tab for worktrees without remembered sidebar state', () => {
    const store = createTestStore()
    seedWorktrees(store, [WT1], { rightSidebarTab: 'checks' })

    store.getState().setActiveWorktree(WT1)

    expect(store.getState().rightSidebarTab).toBe('checks')
  })

  it('does not notify subscribers when reselecting the already-active reconciled worktree', () => {
    const store = createTestStore()
    const tabId = 'terminal-1'
    seedWorktrees(store, [WT1], {
      activeWorktreeId: WT1,
      activeTabId: tabId,
      activeTabType: 'terminal',
      activeTabTypeByWorktree: { [WT1]: 'terminal' },
      tabsByWorktree: { [WT1]: [makeTab({ id: tabId, worktreeId: WT1, ptyId: 'pty-1' })] },
      ptyIdsByTabId: { [tabId]: ['pty-1'] },
      ...singleGroup(WT1, [viewOf(WT1, 'group-1', tabId)]),
      everActivatedWorktreeIds: new Set([WT1]),
      ...noGitHubRefresh()
    })
    const before = store.getState()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    store.getState().setActiveWorktree(WT1)

    unsubscribe()
    expect(listener).not.toHaveBeenCalled()
    expect(store.getState()).toBe(before)
  })

  it('does not clobber the current right sidebar tab when clearing the active worktree', () => {
    const store = createTestStore()
    seedStore(store, {
      activeWorktreeId: WT1,
      rightSidebarTab: 'checks',
      rightSidebarTabByWorktree: { [WT1]: 'search' as never }
    })

    store.getState().setActiveWorktree(null)

    expect(store.getState().activeWorktreeId).toBeNull()
    expect(store.getState().rightSidebarTab).toBe('checks')
    expect(store.getState().rightSidebarTabByWorktree).toEqual({ [WT1]: 'search' })
  })

  it('falls back to the worktree browser tab when the restored editor id belongs to a different worktree', () => {
    const store = createTestStore()
    const otherFileId = '/path/wt2/file.ts'
    seedWorktrees(store, [WT1, WT2], {
      openFiles: [makeOpenFile({ id: otherFileId, worktreeId: WT2 })],
      activeFileIdByWorktree: { [WT1]: otherFileId },
      browserTabsByWorktree: { [WT1]: [browserRow('browser-1', WT1)] },
      activeBrowserTabIdByWorktree: { [WT1]: 'browser-1' },
      activeTabTypeByWorktree: { [WT1]: 'editor' }
    })

    store.getState().setActiveWorktree(WT1)

    const s = store.getState()
    expect(s.activeWorktreeId).toBe(WT1)
    expect(s.activeBrowserTabId).toBe('browser-1')
    expect(s.activeTabType).toBe('browser')
    expect(s.activeFileId).toBeNull()
  })

  it('prefers the unified active tab over stale legacy browser restore state', () => {
    const store = createTestStore()
    seedWorktrees(store, [WT1], {
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'terminal-1') },
      browserTabsByWorktree: { [WT1]: [browserRow('browser-1', WT1)] },
      activeBrowserTabIdByWorktree: { [WT1]: 'browser-1' },
      activeTabTypeByWorktree: { [WT1]: 'browser' },
      ...singleGroup(WT1, [
        viewOf(WT1, 'group-1', 'tab-terminal-1', 'terminal-1'),
        viewOf(WT1, 'group-1', 'tab-browser-1', 'browser-1', 'browser')
      ]),
      // activation has to cope with a workspace that has no saved layout yet
      layoutByWorktree: {}
    })

    store.getState().setActiveWorktree(WT1)

    const s = store.getState()
    expect(s.activeWorktreeId).toBe(WT1)
    expect(s.activeTabType).toBe('terminal')
    expect(s.activeTabTypeByWorktree[WT1]).toBe('terminal')
    expect(s.activeTabId).toBe('terminal-1')
    expect(s.activeBrowserTabId).toBe('browser-1')
  })

  it('ignores stale unified tabs and falls back to terminal-first activation for empty groups', () => {
    const store = createTestStore()
    seedWorktrees(store, [WT1], {
      browserTabsByWorktree: { [WT1]: [browserRow('browser-1', WT1)] },
      activeBrowserTabIdByWorktree: { [WT1]: 'browser-1' },
      activeTabTypeByWorktree: { [WT1]: 'browser' },
      unifiedTabsByWorktree: {
        [WT1]: [viewOf(WT1, 'group-1', 'stale-terminal-tab', 'missing-terminal')]
      },
      groupsByWorktree: { [WT1]: [groupOf(WT1, 'group-1', ['stale-terminal-tab'])] },
      activeGroupIdByWorktree: { [WT1]: 'group-1' }
    })

    store.getState().setActiveWorktree(WT1)

    const s = store.getState()
    expect(s.activeWorktreeId).toBe(WT1)
    expect(s.activeTabType).toBe('terminal')
    expect(s.activeBrowserTabId).toBe('browser-1')
    expect(s.activeTabId).toBeNull()
    expect(s.unifiedTabsByWorktree[WT1]).toEqual([])
    expect(s.groupsByWorktree[WT1][0].activeTabId).toBeNull()
  })

  it('restores terminal surface when switching to a worktree that was last on a terminal tab with open files', () => {
    const store = createTestStore()
    const fileId = '/path/wt1/src/index.ts'
    seedWorktrees(store, [WT1], {
      activeWorktreeId: null,
      tabsByWorktree: { [WT1]: terminalRows(WT1, 'terminal-1') },
      openFiles: [makeOpenFile({ id: fileId, worktreeId: WT1, filePath: fileId })],
      activeFileIdByWorktree: { [WT1]: fileId },
      activeTabTypeByWorktree: { [WT1]: 'terminal' },
      ...noGitHubRefresh()
    })

    store.getState().setActiveWorktree(WT1)

    const s = store.getState()
    expect(s.activeWorktreeId).toBe(WT1)
    expect(s.activeTabType).toBe('terminal')
    // File ID should still be tracked for background state
    expect(s.activeFileId).toBe(fileId)
  })
})
