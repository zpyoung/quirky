import { buildActiveSurfacePatch } from '../../store/slices/tabs/tabs-surface'
import { isWebSessionBrowserPlacementGroupReserved } from '../web-session-browser-placement'
import { reconcileClientOwnedTabPlacement } from '../web-session-client-owned-tab-placement'
import type { BrowserRecordInput } from './apply-browser-records'
import type { WebSessionTabsSyncState } from './state'

export type RetractedBrowserTabInput = Pick<
  BrowserRecordInput,
  'worktreeId' | 'removedBrowserWorkspaceIds' | 'mirroredBrowserTabs'
>

/**
 * Takes down the tab-bar entries of browser pages the server no longer lists, collapsing a group
 * that empties. A page this client hosts is in no layout frame, so no frame would remove its tab.
 */
export function retractedBrowserTabPatch(
  state: WebSessionTabsSyncState,
  { worktreeId, removedBrowserWorkspaceIds, mirroredBrowserTabs }: RetractedBrowserTabInput
): Partial<WebSessionTabsSyncState> {
  // Why: a removed id that is mirrored again is a replacement, not a close.
  const replaced = new Set(mirroredBrowserTabs.map((entry) => entry.workspace.id))
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const nextTabs = tabs.filter(
    (tab) =>
      tab.contentType !== 'browser' ||
      !removedBrowserWorkspaceIds.has(tab.entityId) ||
      replaced.has(tab.entityId)
  )
  if (nextTabs.length === tabs.length) {
    return {}
  }
  const placement = reconcileClientOwnedTabPlacement({
    currentGroups: state.groupsByWorktree[worktreeId] ?? [],
    worktreeId,
    validUnifiedTabIds: new Set(nextTabs.map((tab) => tab.id)),
    adoptedTabs: [],
    placementMoves: [],
    rekeyedTabIds: new Map(),
    intentTabId: null,
    reservedEmptyGroupFallbackTabId: null,
    currentActiveGroupId: state.activeGroupIdByWorktree[worktreeId] ?? null,
    currentLayout: state.layoutByWorktree[worktreeId] ?? null,
    isGroupReserved: (groupId) => isWebSessionBrowserPlacementGroupReserved({ worktreeId, groupId })
  })
  const patch: Partial<WebSessionTabsSyncState> = {
    unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, [worktreeId]: nextTabs },
    ...(placement.groups
      ? { groupsByWorktree: { ...state.groupsByWorktree, [worktreeId]: placement.groups } }
      : {}),
    ...(placement.layout
      ? { layoutByWorktree: { ...state.layoutByWorktree, [worktreeId]: placement.layout } }
      : {}),
    ...(placement.activeGroupId
      ? {
          activeGroupIdByWorktree: {
            ...state.activeGroupIdByWorktree,
            [worktreeId]: placement.activeGroupId
          }
        }
      : {})
  }
  const next = { ...state, ...patch }
  const surface = buildActiveSurfacePatch(next, worktreeId, placement.activeGroupId)
  if (state.activeWorktreeId === worktreeId) {
    return { ...patch, ...surface }
  }
  // Why: only the shown workspace's surface follows; another keeps the global selection.
  const {
    activeBrowserTabId: _browser,
    activeFileId: _file,
    activeTabId: _tab,
    activeTabType: _type,
    ...byWorktree
  } = surface
  return { ...patch, ...byWorktree }
}
