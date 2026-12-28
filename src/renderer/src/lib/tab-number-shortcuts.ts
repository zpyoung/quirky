import {
  selectFloatingAvatar,
  useFloatingAvatarSelection,
  activateFloatingTool
} from '@/components/floating-terminal/floating-workspace-avatar-selection'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import { dedupeTabOrder } from '../../../shared/workspace-layout/tab-order'
import type { Tab } from '../../../shared/tab-types'
import { activateWebRuntimeSessionTab } from '@/runtime/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '@/runtime/web-runtime-session-environment'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'
import {
  getActiveFloatingWorkspaceGroup,
  getFloatingWorkspaceVisibleTabs
} from './floating-workspace-terminal-actions'
import { activateStructuredAgentSessionTab } from './structured-agent-session-tab-activation'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/remote-browser-tab-ownership'

type TabNumberShortcutState = Pick<
  AppState,
  | 'activeGroupIdByWorktree'
  | 'activeView'
  | 'activeWorktreeId'
  | 'groupsByWorktree'
  | 'repos'
  | 'settings'
  | 'unifiedTabsByWorktree'
  | 'worktreesByRepo'
>

export function resolveTabNumberShortcutTarget(
  state: TabNumberShortcutState,
  index: number,
  worktreeId = state.activeView === 'terminal' ? state.activeWorktreeId : null
): Tab | null {
  if (worktreeId === null || index < 0) {
    return null
  }

  const groupId = state.activeGroupIdByWorktree[worktreeId]
  const group =
    state.groupsByWorktree[worktreeId]?.find((candidate) => candidate.id === groupId) ??
    state.groupsByWorktree[worktreeId]?.[0] ??
    null
  if (!group) {
    return null
  }

  const groupTabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => tab.groupId === group.id
  )
  const tabById = new Map(groupTabs.map((tab) => [tab.id, tab]))
  // Why: mirror TabBar's reconcile behavior. Stored group tabOrder is the
  // visible left-to-right source, but stale/missing entries can happen during
  // hydration and drag races, so append currently mounted group tabs.
  const orderedIds = dedupeTabOrder([
    ...group.tabOrder.filter((tabId) => tabById.has(tabId)),
    ...groupTabs.map((tab) => tab.id)
  ])

  return tabById.get(orderedIds[index] ?? '') ?? null
}

export function activateTabNumberShortcut(index: number, workspaceId?: string): boolean {
  const store = useAppStore.getState()
  const floating = workspaceId === FLOATING_TERMINAL_WORKTREE_ID
  const group = floating ? getActiveFloatingWorkspaceGroup(store) : null
  const projection = useFloatingAvatarSelection.getState()
  const hasAvatar = floating && projection.enabled && group?.id === projection.originalGroupId
  if (hasAvatar && index === 0) {
    selectFloatingAvatar()
    return true
  }
  if (floating && !projection.toolsEnabled) {
    return false
  }
  const toolIndex = hasAvatar ? index - 1 : index
  const visibleId = group ? getFloatingWorkspaceVisibleTabs(store, group)[toolIndex]?.tabId : null
  const target = floating
    ? store.unifiedTabsByWorktree[workspaceId]?.find((tab) => tab.id === visibleId)
    : resolveTabNumberShortcutTarget(store, index, workspaceId)
  if (!target) {
    return false
  }

  const worktreeId = target.worktreeId
  activateFloatingTool(worktreeId, target.groupId)
  if (target.contentType === 'agent-session') {
    return activateStructuredAgentSessionTab({ worktreeId, tabId: target.id })
  }
  const runtimeEnvironmentId = floating
    ? null
    : runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(store, worktreeId)
  store.focusGroup(worktreeId, target.groupId)

  if (target.contentType === 'terminal') {
    // a tab-wide focus or host activation picks the first split pane
    const activeLeafId = store.terminalLayoutsByTabId[target.entityId]?.activeLeafId ?? null
    if (runtimeEnvironmentId && isWebRuntimeSessionActive(runtimeEnvironmentId)) {
      void activateWebRuntimeSessionTab({
        worktreeId,
        tabId: target.entityId,
        environmentId: runtimeEnvironmentId,
        leafId: activeLeafId
      })
    }
    store.setActiveTab(target.entityId, worktreeId)
    ensureShortcutTabSelected(target)
    store.setActiveTabType('terminal', worktreeId)
    focusTerminalTabSurface(target.entityId, activeLeafId)
    return true
  }

  if (target.contentType === 'browser') {
    if (
      runtimeEnvironmentId &&
      isWebRuntimeSessionActive(runtimeEnvironmentId) &&
      browserWorkspaceHasRemoteOwner(store, target.entityId, runtimeEnvironmentId)
    ) {
      void activateWebRuntimeSessionTab({
        worktreeId,
        tabId: target.id,
        environmentId: runtimeEnvironmentId
      })
    }
    store.setActiveBrowserTab(target.entityId, worktreeId)
    ensureShortcutTabSelected(target)
    return true
  }

  if (target.contentType === 'plugin') {
    store.activateTab(target.id, { worktreeId })
    store.setActiveTabType('plugin', worktreeId)
    return true
  }

  if (target.contentType === 'simulator') {
    store.activateTab(target.id, { worktreeId })
    store.setActiveTabType('simulator', worktreeId)
    return true
  }

  store.setActiveFile(target.entityId, worktreeId)
  ensureShortcutTabSelected(target)
  store.setActiveTabType('editor', worktreeId)
  return true
}

// A rendered tab can precede its backing entity during hydration.
function ensureShortcutTabSelected(tab: Tab): void {
  const state = useAppStore.getState()
  const group = state.groupsByWorktree[tab.worktreeId]?.find((item) => item.id === tab.groupId)
  if (group?.activeTabId !== tab.id) {
    state.activateTab(tab.id, { worktreeId: tab.worktreeId })
  }
}
