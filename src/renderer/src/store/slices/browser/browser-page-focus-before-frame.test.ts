import { expect, it } from 'vitest'
import type { BrowserPage, BrowserWorkspace } from '../../../../../shared/browser-workspace-types'
import {
  createTestStore,
  makeTabGroup,
  makeUnifiedTab,
  makeWorktree,
  seedStore
} from '../store-test-helpers'
import { showFramePatch } from '../tabs/moved-tab-selection'

const WT = 'repo1::/path/wt1'

it('shows a page focused before its tab was drawn, in the frame that draws the tab', () => {
  const page: BrowserPage = {
    id: 'page-1',
    workspaceId: 'browser-1',
    worktreeId: WT,
    url: 'https://example.com/',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
  const workspace: BrowserWorkspace = {
    ...page,
    id: 'browser-1',
    activePageId: page.id,
    pageIds: [page.id]
  }
  const shell = makeUnifiedTab({
    id: 'shell',
    entityId: 'shell',
    contentType: 'terminal',
    groupId: 'g-1',
    worktreeId: WT
  })
  const group = makeTabGroup({
    id: 'g-1',
    worktreeId: WT,
    activeTabId: 'shell',
    tabOrder: ['shell']
  })
  const store = createTestStore()
  seedStore(store, {
    worktreesByRepo: { repo1: [makeWorktree({ id: WT, repoId: 'repo1', path: '/path/wt1' })] },
    activeWorktreeId: WT,
    unifiedTabsByWorktree: { [WT]: [shell] },
    groupsByWorktree: { [WT]: [group] },
    activeGroupIdByWorktree: { [WT]: 'g-1' },
    browserTabsByWorktree: { [WT]: [workspace] },
    browserPagesByWorkspace: { 'browser-1': [page] }
  })

  store.getState().focusBrowserTabInWorktree(WT, page.id, { surfacePane: true })
  expect(store.getState().groupsByWorktree[WT]![0]!.activeTabId).toBe('shell')
  showFramePatch(store, {
    unifiedTabsByWorktree: {
      [WT]: [
        shell,
        makeUnifiedTab({
          id: 'server-tab',
          entityId: 'browser-1',
          contentType: 'browser',
          groupId: 'g-1',
          worktreeId: WT
        })
      ]
    },
    groupsByWorktree: { [WT]: [{ ...group, tabOrder: ['shell', 'server-tab'] }] }
  })

  expect(store.getState().groupsByWorktree[WT]![0]!.activeTabId).toBe('server-tab')
  expect(store.getState().activeBrowserTabId).toBe('browser-1')
})
