import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../../shared/execution-host'
import { RUNTIME_PLUGIN_TAB_PREFIX } from '../../../shared/plugins/plugin-tab-key'
import type {
  PluginPanelSource,
  PluginSearchItem,
  PluginSearchSource
} from '../../../shared/plugins/plugin-search'
import type { Worktree } from '../../../shared/worktree/types'
import { ensurePluginTab, openPluginPanelFromHost } from './ensure-plugin-tab'
import { getPaletteWorktreeExecutionHostId } from './palette-repo-resolution'
import { navigatePluginPanel } from './plugin-panel-navigation'
import { activateAndRevealWorkspace } from './worktree-activation'

export type PluginSearchResult = {
  source: PluginSearchSource
  hostId: ExecutionHostId
  hostLabel: string
  item: PluginSearchItem
}

/** The open workspace when it is on this host, or else the host's most recent one. */
function workspaceOnHost(hostId: ExecutionHostId, workspaces: readonly Worktree[]) {
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  const onHost = workspaces.filter(
    (workspace) => !workspace.isArchived && getPaletteWorktreeExecutionHostId(workspace) === hostId
  )
  return (
    (activeWorkspaceExecutionHostId === hostId &&
      onHost.find(({ id }) => id === activeWorktreeId)) ||
    onHost.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id))[0]
  )
}

/** Sends the result's route to its panel, which checks access again before showing it. */
export function openPluginSearchResult(
  {
    source,
    hostId,
    item
  }: Pick<PluginSearchResult, 'hostId'> & {
    source: PluginPanelSource
    item: Pick<PluginSearchItem, 'projectKey' | 'route'>
  },
  workspaces: readonly Worktree[]
): 'opened' | 'no-workspace' | 'unavailable' {
  const target = { slotId: source.slotId, projectKey: item.projectKey, resourceId: item.route }
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    if (!useAppStore.getState().activeWorktreeId) {
      return 'no-workspace'
    }
    const plugin = usePluginPanelsStore
      .getState()
      .plugins.find(({ pluginKey }) => pluginKey === source.pluginKey)
    if (plugin?.generation !== source.generation) {
      return 'unavailable'
    }
    try {
      openPluginPanelFromHost(source.pluginKey, source.panelId, target)
    } catch {
      return 'unavailable'
    }
  } else {
    const workspace = workspaceOnHost(hostId, workspaces)
    if (
      !workspace ||
      !activateAndRevealWorkspace(workspace.id, {
        executionHostId: hostId
      })
    ) {
      return 'no-workspace'
    }
    const tabId = ensurePluginTab(workspace.id, `${RUNTIME_PLUGIN_TAB_PREFIX}${source.tabKey}`, {
      executionHostId: hostId,
      label: source.panelTitle
    })
    navigatePluginPanel({ tabId, generation: source.generation }, target)
  }
  const store = useAppStore.getState()
  store.setActiveView('terminal')
  if (store.agentDashboardDrawerOpen) {
    store.setAgentDashboardDrawerOpen(false)
  }
  return 'opened'
}
