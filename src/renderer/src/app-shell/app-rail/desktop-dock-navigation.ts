import { useLayoutEffect } from 'react'
import { useAppStore, type AppState } from '@/store'
import { openAvatarTab } from '@/components/avatar/open-avatar-tab'
import { applyWorktreeNavViewEntry } from '@/lib/worktree-nav-view-history-replay'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-tab-key'
import type { ActiveRightSidebarTab, TopLevelView } from '../../../../shared/ui-chrome-types'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { getDefaultUIState } from '../../../../shared/constants'
import type { PersistedUIState } from '../../../../shared/persisted-ui-state-types'
import {
  DEFAULT_DOCK_LAYOUT,
  DOCK_SLOTS,
  dockHome,
  legacyDockTool,
  type DockOpenTools,
  type RailPage,
  type RailPageId
} from './dock-layout'
import { dockLayoutStore } from './dock-layout-store'

export function closeDesktopRailPage(): void {
  const state = useAppStore.getState()
  switch (state.activeView) {
    case 'terminal':
      return
    case 'tasks':
      state.closeTaskPage()
      break
    case 'automations':
      state.closeAutomationsPage()
      break
    case 'heimdall':
      state.closeHeimdallPage()
      break
    case 'settings':
      state.closeSettingsPage()
      break
    case 'space':
      state.closeSpacePage()
      break
    case 'skills':
      state.closeSkillsPage()
      break
    case 'mobile':
      state.closeMobilePage()
      break
  }
  if (useAppStore.getState().activeView !== 'terminal') {
    state.setActiveView('terminal')
  }
}

export function openDesktopRailPage(id: RailPageId): void {
  const state = useAppStore.getState()
  switch (id) {
    case 'tasks':
      state.openTaskPage()
      return
    case 'automations':
      state.openAutomationsPage()
      return
    case 'skills':
      state.openSkillsPage()
      return
    case 'mobile':
      state.openMobilePage()
      return
    case 'artifacts':
    case 'plugins':
      state.setActiveView(id)
      return
    default:
      if (isPluginPanelTabKey(id)) {
        useAppStore.setState({ activeView: 'plugin-page', activePluginPage: id })
      }
  }
}

/** Returns an active task detail to its list before toggling the page back to the workspace. */
export function selectDesktopRailPage(id: RailPageId): void {
  const state = useAppStore.getState()
  if (id !== selectedRailPage(state.activeView, state.activePluginPage)) {
    openDesktopRailPage(id)
    return
  }
  const data = state.taskPageData
  if (
    id === 'tasks' &&
    (data.openGitHubWorkItem ||
      data.openGitLabWorkItem ||
      data.openLinearIssue ||
      data.openJiraIssue)
  ) {
    state.recordViewVisit('tasks')
    applyWorktreeNavViewEntry('tasks')
    return
  }
  closeDesktopRailPage()
}

export function selectedRailPage(
  view: TopLevelView,
  pluginPage: AppState['activePluginPage']
): RailPageId | null {
  switch (view) {
    case 'tasks':
    case 'automations':
    case 'skills':
    case 'mobile':
    case 'artifacts':
    case 'plugins':
      return view
    case 'plugin-page':
      return pluginPage ?? null
    default:
      return null
  }
}

export function publishDesktopDockSlots(open: DockOpenTools | null): void {
  const previous = useAppStore.getState().desktopDockSlots
  if (
    previous === open ||
    (previous && open && DOCK_SLOTS.every((slot) => previous[slot] === open[slot]))
  ) {
    return
  }
  useAppStore.setState({ desktopDockSlots: open })
}

export function toggleSidebarCommand(side: 'left' | 'right', legacyToggle: () => void): void {
  const { desktopDockSlots, rightSidebarTab, activeWorktreeId } = useAppStore.getState()
  if (desktopDockSlots === undefined) {
    legacyToggle()
    return
  }
  const id =
    side === 'left'
      ? 'worktrees'
      : legacyDockTool(
          rightSidebarTab,
          parseWorkspaceKey(activeWorktreeId ?? '')?.type === 'folder'
        )
  const slot = dockHome(dockLayoutStore.getSnapshot(), id)
  if (desktopDockSlots?.[slot] === id) {
    dockLayoutStore.dispatch({ type: 'close', slot })
  } else {
    closeDesktopRailPage()
    dockLayoutStore.dispatch({ type: 'open', id })
  }
}

/** Shows the worktree list, whichever of the two layouts is drawing it. */
export function revealWorktreeSidebar(): void {
  const { desktopDockSlots, setSidebarOpen } = useAppStore.getState()
  setSidebarOpen(true)
  if (
    desktopDockSlots !== undefined &&
    desktopDockSlots?.[dockHome(dockLayoutStore.getSnapshot(), 'worktrees')] !== 'worktrees'
  ) {
    closeDesktopRailPage()
    dockLayoutStore.dispatch({ type: 'open', id: 'worktrees' })
  }
}

export function carryOverSidebar(persisted: PersistedUIState): void {
  const { settings, sidebarWidth, rightSidebarWidth, rightSidebarOpen, rightSidebarTab } =
    useAppStore.getState()
  const defaults = getDefaultUIState()
  const hadSidebar =
    persisted.lastActiveRepoId !== null ||
    persisted.lastActiveWorktreeId !== null ||
    sidebarWidth !== defaults.sidebarWidth ||
    rightSidebarWidth !== defaults.rightSidebarWidth ||
    rightSidebarOpen !== defaults.rightSidebarOpen ||
    rightSidebarTab !== defaults.rightSidebarTab
  const hiddenPages: RailPage[] = []
  if (settings?.showTasksButton === false) {
    hiddenPages.push('tasks')
  }
  if (settings?.showAutomationsButton === false) {
    hiddenPages.push('automations')
  }
  if (settings?.showMobileButton === false) {
    hiddenPages.push('mobile')
  }
  // Skills was off by default; don't carry that old default into a fresh install.
  if (settings?.showSkillsButton === false && hadSidebar) {
    hiddenPages.push('skills')
  }
  dockLayoutStore.initialize({
    sidebarWidth: hadSidebar ? sidebarWidth : DEFAULT_DOCK_LAYOUT.sizes.leftWidth,
    rightSidebarWidth: hadSidebar ? rightSidebarWidth : DEFAULT_DOCK_LAYOUT.sizes.rightWidth,
    rightSidebarOpen: hadSidebar && rightSidebarOpen,
    rightSidebarTab,
    hiddenPages
  })
}

export function useDesktopDockRoutes(): void {
  useLayoutEffect(() => {
    type PanelRequest = { open: boolean; tab: ActiveRightSidebarTab }
    let pending: PanelRequest | null = null
    let scheduled = false
    let alive = true
    const unsubscribe = useAppStore.subscribe((next, previous) => {
      if (!next.persistedUIReady || !previous.persistedUIReady) {
        return
      }
      if (next.sidebarOpen && !previous.sidebarOpen) {
        dockLayoutStore.dispatch({ type: 'open', id: 'worktrees' })
      }
      const newRequest = next.rightSidebarRouteRequestId !== previous.rightSidebarRouteRequestId
      if (
        !newRequest &&
        (next.activeWorktreeId !== previous.activeWorktreeId ||
          next.rightSidebarOpen === previous.rightSidebarOpen)
      ) {
        return
      }
      pending = { open: next.rightSidebarOpen, tab: next.rightSidebarTab }
      if (scheduled) {
        return
      }
      scheduled = true
      // Existing clients frequently write the open flag and tab in either order.
      queueMicrotask(() => {
        scheduled = false
        if (!alive || !pending) {
          return
        }
        const request = pending
        pending = null
        // Live requests from older desktop entry points still mean Avatar, not a Files dock.
        // Restored obsolete selections are normalized separately and never issue focus intent.
        if (request.tab === 'avatar') {
          if (request.open) {
            openAvatarTab()
          }
          return
        }
        const aggregateFolder =
          parseWorkspaceKey(useAppStore.getState().activeWorktreeId ?? '')?.type === 'folder'
        const id = legacyDockTool(request.tab, aggregateFolder)
        if (request.open) {
          closeDesktopRailPage()
          dockLayoutStore.dispatch({ type: 'open', id })
        } else {
          const layout = dockLayoutStore.getSnapshot()
          const slot = dockHome(layout, id)
          if (layout.open[slot] === id) {
            dockLayoutStore.dispatch({ type: 'close', slot })
          }
        }
      })
    })
    return () => {
      alive = false
      unsubscribe()
      useAppStore.setState({ desktopDockSlots: undefined })
    }
  }, [])
}
