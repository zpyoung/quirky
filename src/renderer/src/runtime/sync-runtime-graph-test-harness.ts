import type { AgentStatusEntry } from '../../../shared/agent-status-types'
import type { AppState } from '../store/types'

export function makeState(overrides: Partial<AppState> = {}): AppState {
  return {
    tabsByWorktree: {},
    terminalLayoutsByTabId: {} as AppState['terminalLayoutsByTabId'],
    runtimePaneTitlesByTabId: {} as AppState['runtimePaneTitlesByTabId'],
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    tabBarOrderByWorktree: {},
    activeFileId: null,
    activeFileIdByWorktree: {},
    activeTabType: 'terminal',
    activeTabTypeByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    browserTabsByWorktree: {},
    browserPagesByWorkspace: {},
    browserCertificateFailuresByPageId: {},
    openFiles: [],
    editorDrafts: {},
    activeTabId: null,
    agentStatusByPaneKey: {},
    agentStatusEpoch: 0,
    ...overrides
  } as AppState
}

export function makeAgentStatusEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'working',
    prompt: 'fix parity',
    updatedAt: 1_700_000_000_000,
    stateStartedAt: 1_699_999_999_000,
    agentType: 'codex',
    paneKey: 'term-1:11111111-1111-4111-8111-111111111111',
    terminalTitle: 'codex [working]',
    stateHistory: [],
    ...overrides
  }
}

/** makeState for hand-written slices that carry only the fields the publisher reads. */
export function makeGraphState(overrides: { [K in keyof AppState]?: unknown } = {}): AppState {
  // SAFETY: graph sync reads only the members each test seeds.
  return makeState(overrides as Partial<AppState>)
}

export function leafLayout(leafId: string, ptyId?: string, extra: object = {}) {
  return {
    root: { type: 'leaf' as const, leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ...(ptyId ? { ptyIdsByLeafId: { [leafId]: ptyId } } : {}),
    ...extra
  }
}

export function splitLayout(
  [first, second]: readonly [string, string],
  activeLeafId: string,
  extra: object = {}
) {
  return {
    root: {
      type: 'split' as const,
      direction: 'horizontal' as const,
      first: { type: 'leaf' as const, leafId: first },
      second: { type: 'leaf' as const, leafId: second }
    },
    activeLeafId,
    expandedLeafId: null,
    ...extra
  }
}

/** A side-by-side split of the groups `group-left` and `group-right`. */
export function leftRightGroupSplit(extra: object = {}) {
  return {
    type: 'split' as const,
    direction: 'horizontal' as const,
    first: { type: 'leaf' as const, groupId: 'group-left' },
    second: { type: 'leaf' as const, groupId: 'group-right' },
    ...extra
  }
}

export function terminalTab(id: string, title: string, extra: object = {}) {
  return { id, worktreeId: 'wt-1', title, customTitle: null, ...extra }
}

export function tabGroup(
  id: string,
  activeTabId: string,
  tabOrder: string[] = [activeTabId],
  recentTabIds?: string[]
) {
  return { id, activeTabId, tabOrder, ...(recentTabIds ? { recentTabIds } : {}) }
}

export function unifiedTab(
  id: string,
  contentType: string,
  entityId: string,
  title: string,
  groupId = 'group-1'
) {
  return { id, groupId, contentType, entityId, title }
}

/** A clean edit-mode file of worktree `wt-1`, whose id is its path under `/repo`. */
export function openFile(relativePath: string, extra: object = {}) {
  return {
    id: `/repo/${relativePath}`,
    filePath: `/repo/${relativePath}`,
    relativePath,
    worktreeId: 'wt-1',
    language: 'typescript',
    mode: 'edit' as const,
    isDirty: false,
    ...extra
  }
}

export function browserWorkspace(id: string, url: string, title: string, extra: object = {}) {
  return {
    id,
    worktreeId: 'wt-1',
    activePageId: 'page-1',
    pageIds: ['page-1'],
    url,
    title,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    ...extra
  }
}

export function browserPage(workspaceId: string, url: string, title: string, extra: object = {}) {
  return {
    id: 'page-1',
    workspaceId,
    worktreeId: 'wt-1',
    url,
    title,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    ...extra
  }
}
