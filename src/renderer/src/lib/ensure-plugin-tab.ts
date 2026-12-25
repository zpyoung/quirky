import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { usePluginPanelDialogStore } from '@/store/plugin-panel-dialog'
import { pluginCommandSelection } from './plugin-command-selection'
import { createBrowserUuid } from './browser-uuid'
import { hasPluginGroupMember, localProjectKey } from './plugin-project-menu'
import {
  navigatePluginPanel,
  PLUGIN_APPROVAL_SLOT,
  type PanelSlotTarget
} from './plugin-panel-navigation'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { recordOpenedDrawnTabInLayoutOwner } from './drawn-tab-layout-owner'

type EnsurePluginTabOptions = {
  targetGroupId?: string
  /** When true, activate the tab and focus its group (default true). */
  surfacePane?: boolean
  executionHostId?: ExecutionHostId
  label?: string
}

function resolvePanelTitle(tabKey: string): string {
  for (const plugin of usePluginPanelsStore.getState().plugins) {
    const panel = plugin.panels.find((entry) => entry.tabKey === tabKey)
    if (panel) {
      return panel.title
    }
  }
  return tabKey
}

/** One tab per plugin panel per workspace: focuses the existing tab instead of creating a duplicate. */
export function ensurePluginTab(
  worktreeId: string,
  tabKey: string,
  options?: EnsurePluginTabOptions
): string {
  const store = useAppStore.getState()
  const shouldSurface = options?.surfacePane ?? true
  const existing = (store.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (tab) =>
      tab.contentType === 'plugin' &&
      tab.entityId === tabKey &&
      (!options?.executionHostId || tab.executionHostId === options.executionHostId)
  )
  if (existing) {
    if (shouldSurface && store.activeWorktreeId === worktreeId) {
      store.activateTab(existing.id)
      store.focusGroup(worktreeId, existing.groupId)
      store.setActiveTabType('plugin', worktreeId)
    }
    return existing.id
  }

  const targetGroupId =
    options?.targetGroupId ??
    store.activeGroupIdByWorktree[worktreeId] ??
    store.groupsByWorktree[worktreeId]?.[0]?.id
  const tabId = createBrowserUuid()
  store.createUnifiedTab(worktreeId, 'plugin', {
    id: tabId,
    entityId: tabKey,
    label: options?.label ?? resolvePanelTitle(tabKey),
    activate: shouldSurface,
    ...(targetGroupId ? { targetGroupId } : {}),
    ...(options?.executionHostId ? { executionHostId: options.executionHostId } : {})
  })
  const drawn = store.getTab(tabId)
  if (drawn) {
    recordOpenedDrawnTabInLayoutOwner(useAppStore.getState(), drawn)
  }
  if (shouldSurface) {
    store.activateTab(tabId)
    store.setActiveTabType('plugin', worktreeId)
    const groupId = store.getTab(tabId)?.groupId
    if (groupId) {
      store.focusGroup(worktreeId, groupId)
    }
  }
  return tabId
}

/** The `tabId` of a panel that fills the window instead of a workspace tab. */
export const pluginPageTabId = (tabKey: string): string => `page:${tabKey}`

/** Shows a main panel in the open workspace, or as a page of its own while none is open. */
export function showMainPluginPanel(tabKey: `plugin:${string}`): string {
  const { activeWorktreeId, setActiveView } = useAppStore.getState()
  if (activeWorktreeId) {
    setActiveView('terminal')
    return ensurePluginTab(activeWorktreeId, tabKey)
  }
  useAppStore.setState({ activeView: 'plugin-page', activePluginPage: tabKey })
  return pluginPageTabId(tabKey)
}

/** The plugin's main panel, by id or its first, with the run to navigate; null while it can't open. */
function openableMainPanel(pluginKey: string, panelId?: string) {
  const plugin = usePluginPanelsStore.getState().plugins.find((p) => p.pluginKey === pluginKey)
  const panel = plugin?.panels.find(
    (p) => p.location === 'main' && (panelId === undefined || p.id === panelId)
  )
  if (
    !plugin?.generation ||
    plugin.needsReconsent ||
    !['idle', 'running', 'restarting'].includes(plugin.status) ||
    !panel
  ) {
    return null
  }
  return { plugin, panel, generation: plugin.generation }
}

/**
 * Opens a plugin's main panel, in the active workspace if there is one, on `target` if given. False
 * when it can't.
 */
export function openPluginMainPanel(pluginKey: string, target?: PanelSlotTarget): boolean {
  const openable = openableMainPanel(pluginKey)
  if (!openable) {
    return false
  }
  const tabId = showMainPluginPanel(openable.panel.tabKey)
  if (target) {
    navigatePluginPanel({ tabId, generation: openable.generation }, target)
  }
  return true
}

/** As `openPluginMainPanel`, telling the plugin which of its owner approvals was opened, if known. */
export function openPluginApprovalPanel(
  pluginKey: string,
  approval?: { projectKey: string; correlationId: string }
): boolean {
  return openPluginMainPanel(
    pluginKey,
    approval && {
      slotId: PLUGIN_APPROVAL_SLOT,
      projectKey: approval.projectKey,
      resourceId: approval.correlationId
    }
  )
}

export function openPluginPanelCommand(
  pluginKey: string,
  panelId: string,
  commandId: string
): void {
  const openable = openableMainPanel(pluginKey, panelId)
  const worktreeId = useAppStore.getState().activeWorktreeId
  const handler = openable?.plugin.commands.find((command) => command.id === commandId)?.handler
  const dialog = handler?.type === 'panel' && handler.presentation === 'dialog'
  if (
    !openable ||
    (dialog ? !openable.plugin.projectScopes?.length : !worktreeId) ||
    handler?.type !== 'panel' ||
    handler.panelId !== panelId
  ) {
    throw new Error('Plugin panel command unavailable')
  }
  const { plugin, panel, generation } = openable
  const selection = pluginCommandSelection(useAppStore.getState(), plugin, handler.selection)
  if (dialog) {
    const dialogId = usePluginPanelDialogStore.getState().open({
      pluginKey,
      tabKey: panel.tabKey,
      title: plugin.commands.find((command) => command.id === commandId)?.title ?? panel.title
    })
    if (dialogId) {
      navigatePluginPanel(
        { tabId: dialogId, generation },
        { command: commandId, selection, presentation: 'dialog' }
      )
    }
    return
  }
  if (!worktreeId) {
    return
  }
  useAppStore.getState().setActiveView('terminal')
  const tabId = ensurePluginTab(worktreeId, panel.tabKey)
  navigatePluginPanel(
    { tabId, generation },
    selection ? { command: commandId, selection } : commandId
  )
}

/** Surfaces a plugin panel in the location assigned by its manifest. */
export function openPluginPanelFromHost(
  pluginKey: string,
  panelId: string,
  target?: PanelSlotTarget
): void {
  const plugin = usePluginPanelsStore
    .getState()
    .plugins.find((entry) => entry.pluginKey === pluginKey)
  const panel = plugin?.panels.find((entry) => entry.id === panelId)
  if (!panel || !plugin) {
    return
  }
  const store = useAppStore.getState()
  if (target) {
    const slot = plugin.slots?.find((item) => item.id === target.slotId && item.panel === panelId)
    if (
      !slot ||
      !plugin.generation ||
      plugin.needsReconsent ||
      !['idle', 'running'].includes(plugin.status) ||
      panel.location !== 'main' ||
      (slot.location === 'group'
        ? !target.groupId ||
          target.projectKey !== undefined ||
          !hasPluginGroupMember(store, target.groupId, plugin.projectScopes)
        : target.groupId !== undefined ||
          (slot.location === 'settings'
            ? target.projectKey !== undefined
            : !target.projectKey || !plugin.projectScopes?.includes(target.projectKey))) ||
      ((slot.location === 'project' || slot.location === 'projectSettings') &&
        !store.repos.some((repo) => localProjectKey(repo) === target.projectKey))
    ) {
      throw new Error('Plugin panel target unavailable')
    }
    if (store.activeView === 'settings') {
      store.closeSettingsPage()
    }
    const tabId = showMainPluginPanel(panel.tabKey)
    navigatePluginPanel({ tabId, generation: plugin.generation }, target)
    return
  }
  if (panel.location === 'page') {
    useAppStore.setState({ activeView: 'plugin-page', activePluginPage: panel.tabKey })
    return
  }
  if (panel.location === 'main') {
    // A worker can ask for this at any time, so it never leaves the page the user is on.
    if (store.activeWorktreeId) {
      ensurePluginTab(store.activeWorktreeId, panel.tabKey)
    }
    return
  }
  store.setRightSidebarOpen(true)
  store.setRightSidebarTab(panel.tabKey)
}
