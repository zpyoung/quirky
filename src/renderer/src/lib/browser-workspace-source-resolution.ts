import type { Tab } from '../../../shared/tab-types'
import type { AppState } from '../store/types'

export type BrowserWorkspaceOwner = {
  worktreeId: string
  workspaceId: string
}

type BrowserWorkspaceOwnershipState = Pick<
  AppState,
  'browserTabsByWorktree' | 'browserPagesByWorkspace'
>

function workspaceContainsSource(
  state: BrowserWorkspaceOwnershipState,
  workspaceId: string,
  sourceId: string
): boolean {
  return (
    workspaceId === sourceId ||
    state.browserPagesByWorkspace[workspaceId]?.some((page) => page.id === sourceId) === true
  )
}

function findOwnerInWorktree(
  state: BrowserWorkspaceOwnershipState,
  worktreeId: string,
  sourceId: string
): BrowserWorkspaceOwner | null {
  const workspaces = state.browserTabsByWorktree[worktreeId]
  if (workspaces) {
    for (const workspace of workspaces) {
      if (workspaceContainsSource(state, workspace.id, sourceId)) {
        return { worktreeId, workspaceId: workspace.id }
      }
    }
  }
  return null
}

export function resolveBrowserWorkspaceOwner(
  state: BrowserWorkspaceOwnershipState,
  sourceId: string,
  requiredWorktreeId?: string
): BrowserWorkspaceOwner | null {
  if (requiredWorktreeId) {
    return findOwnerInWorktree(state, requiredWorktreeId, sourceId)
  }
  for (const worktreeId in state.browserTabsByWorktree) {
    const owner = findOwnerInWorktree(state, worktreeId, sourceId)
    if (owner) {
      return owner
    }
  }
  return null
}

/** Keep cached owners when unrelated workspaces change; find late owners in changed slices. */
export function refreshBrowserWorkspaceOwner(
  state: BrowserWorkspaceOwnershipState,
  prev: BrowserWorkspaceOwnershipState,
  currentOwner: BrowserWorkspaceOwner | null,
  sourceId: string
): BrowserWorkspaceOwner | null {
  const { browserTabsByWorktree: tabs, browserPagesByWorkspace: pages } = state
  const tabsChanged = tabs !== prev.browserTabsByWorktree
  const pagesChanged = pages !== prev.browserPagesByWorkspace
  if (!tabsChanged && !pagesChanged) {
    return currentOwner
  }
  if (currentOwner) {
    const { worktreeId, workspaceId } = currentOwner
    const workspaces = tabs[worktreeId]
    if (
      (workspaces === prev.browserTabsByWorktree[worktreeId] ||
        workspaces?.some((workspace) => workspace.id === workspaceId)) &&
      (pages[workspaceId] === prev.browserPagesByWorkspace[workspaceId] ||
        workspaceContainsSource(state, workspaceId, sourceId))
    ) {
      return currentOwner
    }
    return resolveBrowserWorkspaceOwner(state, sourceId)
  }
  if (tabsChanged) {
    for (const worktreeId in tabs) {
      if (tabs[worktreeId] !== prev.browserTabsByWorktree[worktreeId]) {
        const owner = findOwnerInWorktree(state, worktreeId, sourceId)
        if (owner) {
          return owner
        }
      }
    }
  }
  if (pagesChanged) {
    for (const workspaceId in pages) {
      const workspacePages = pages[workspaceId]
      if (
        workspacePages !== prev.browserPagesByWorkspace[workspaceId] &&
        workspacePages.some((page) => page.id === sourceId)
      ) {
        return resolveBrowserWorkspaceOwner(state, workspaceId)
      }
    }
  }
  return null
}

/**
 * The unified tab wrapping a source browser page. Anything but exactly one live wrapper in the
 * caller's workspace is ambiguous, so the caller omits the source relationship.
 */
export function resolveBrowserSourceUnifiedTab(
  state: Pick<
    AppState,
    | 'browserTabsByWorktree'
    | 'browserPagesByWorkspace'
    | 'unifiedTabsByWorktree'
    | 'groupsByWorktree'
  >,
  sourcePageId: string,
  worktreeId: string
): Tab | undefined {
  const owningWorkspaceIds = (state.browserTabsByWorktree[worktreeId] ?? [])
    .filter((workspace) =>
      (state.browserPagesByWorkspace[workspace.id] ?? []).some((page) => page.id === sourcePageId)
    )
    .map((workspace) => workspace.id)
  if (owningWorkspaceIds.length !== 1) {
    return undefined
  }
  const wrappers = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => tab.contentType === 'browser' && tab.entityId === owningWorkspaceIds[0]
  )
  if (wrappers.length !== 1) {
    return undefined
  }
  const wrapper = wrappers[0]
  const group = (state.groupsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === wrapper.groupId
  )
  return group?.tabOrder.includes(wrapper.id) ? wrapper : undefined
}
