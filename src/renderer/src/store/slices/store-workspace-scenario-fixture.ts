import type { BrowserWorkspace } from '../../../../shared/browser-workspace-types'
import type { Tab, TabContentType } from '../../../../shared/tab-types'
import type { TerminalLayoutSnapshot } from '../../../../shared/terminal-tab-types'
import type { AppState } from '../types'
import {
  makeTab,
  makeTabGroup,
  makeUnifiedTab,
  makeWorktree,
  seedStore,
  type createTestStore
} from './store-test-helpers'

type TestStore = ReturnType<typeof createTestStore>

export const WT1 = 'repo1::/path/wt1'
export const WT2 = 'repo1::/path/wt2'

export function worktreeAt(id: string, overrides: Partial<ReturnType<typeof makeWorktree>> = {}) {
  return makeWorktree({ id, repoId: 'repo1', path: id.slice('repo1::'.length), ...overrides })
}

export function seedWorktrees(
  store: TestStore,
  worktreeIds: string[],
  state: Partial<AppState> = {}
): void {
  seedStore(store, {
    worktreesByRepo: { repo1: worktreeIds.map((id) => worktreeAt(id)) },
    ...state
  })
}

export function terminalRows(worktreeId: string, ...ids: string[]) {
  return ids.map((id) => makeTab({ id, worktreeId }))
}

export function browserRow(id: string, worktreeId: string): BrowserWorkspace {
  return {
    id,
    worktreeId,
    url: 'https://example.com',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 0
  }
}

export function viewOf(
  worktreeId: string,
  groupId: string,
  id: string,
  entityId = id,
  contentType: TabContentType = 'terminal'
): Tab {
  return makeUnifiedTab({ id, entityId, worktreeId, groupId, contentType })
}

export function groupOf(
  worktreeId: string,
  id: string,
  tabOrder: string[],
  activeTabId: string | null = tabOrder[0] ?? null
) {
  return makeTabGroup({ id, worktreeId, activeTabId, tabOrder })
}

/** A workspace whose views all sit in one focused group. */
export function singleGroup(
  worktreeId: string,
  views: Tab[],
  activeTabId = views[0].id
): Partial<AppState> {
  const groupId = views[0].groupId
  return {
    unifiedTabsByWorktree: { [worktreeId]: views },
    groupsByWorktree: {
      [worktreeId]: [
        groupOf(
          worktreeId,
          groupId,
          views.map((view) => view.id),
          activeTabId
        )
      ]
    },
    activeGroupIdByWorktree: { [worktreeId]: groupId },
    layoutByWorktree: { [worktreeId]: { type: 'leaf', groupId } }
  }
}

export function splitLayout(
  first: string,
  second: string,
  ptyIdsByLeafId?: Record<string, string>
): TerminalLayoutSnapshot {
  return {
    root: {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', leafId: first },
      second: { type: 'leaf', leafId: second }
    },
    activeLeafId: second,
    expandedLeafId: null,
    ...(ptyIdsByLeafId ? { ptyIdsByLeafId } : {})
  }
}
