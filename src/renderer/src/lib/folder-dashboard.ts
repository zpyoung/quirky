import { z } from 'zod'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspace-execution-host'
import { folderWorkspaceKey } from '../../../shared/workspace-scope'
import { openPluginPanelFromHost } from './ensure-plugin-tab'

const pluginKey = 'quirky.workstreams'
const workspaceRoutes = z.object({
  workspaceRoutes: z.array(
    z.object({
      projectKey: z.string(),
      workstreamId: z.string().min(1),
      hostId: z.string(),
      workspaceKey: z.string().nullish(),
      homePath: z.string().nullish()
    })
  )
})

function dashboardPlugin() {
  return usePluginPanelsStore
    .getState()
    .plugins.find(
      (plugin) =>
        plugin.pluginKey === pluginKey &&
        !plugin.needsReconsent &&
        (plugin.status === 'running' || plugin.status === 'idle') &&
        plugin.projectScopes?.length &&
        plugin.slots?.some(
          (slot) => slot.id === 'workstreams-workspace' && slot.panel === 'workstreams'
        )
    )
}

function selectedTab(workspaceKey: string) {
  const state = useAppStore.getState()
  const groupId = state.activeGroupIdByWorktree[workspaceKey]
  return state.groupsByWorktree[workspaceKey]?.find((group) => group.id === groupId)?.activeTabId
}

export async function openFolderDashboard(
  folderId: string,
  executionHostId?: ExecutionHostId
): Promise<void> {
  const plugin = dashboardPlugin()
  if (!plugin?.generation) {
    return
  }
  const state = useAppStore.getState()
  const workspaceKey = folderWorkspaceKey(folderId)
  const hostId = executionHostId ?? state.activeWorkspaceExecutionHostId ?? 'local'
  const folder = state.folderWorkspaces.find(
    (item) => item.id === folderId && getFolderWorkspaceHostId(item, state.projectGroups) === hostId
  )
  if (!folder || state.activeWorktreeId !== workspaceKey) {
    return
  }
  const tabId = selectedTab(workspaceKey)
  // Ask for the plugin's approved homes without disclosing the clicked folder to it.
  const result = await window.api.plugins
    .invokeCommand({ pluginKey, commandId: 'panel.projects', args: {} })
    .catch((error) => {
      console.warn('Workstreams dashboard lookup failed', error)
      return null
    })
  const current = useAppStore.getState()
  if (
    current.activeWorktreeId !== workspaceKey ||
    current.activeView !== 'terminal' ||
    current.activeWorkspaceExecutionHostId !== state.activeWorkspaceExecutionHostId ||
    (tabId && selectedTab(workspaceKey) !== tabId) ||
    dashboardPlugin()?.generation !== plugin.generation
  ) {
    return
  }
  const parsed = workspaceRoutes.safeParse(result)
  if (!parsed.success) {
    return
  }
  const route = parsed.data.workspaceRoutes.find(
    (entry) =>
      entry.hostId === hostId &&
      (entry.workspaceKey
        ? entry.workspaceKey === workspaceKey
        : entry.homePath === folder.folderPath) &&
      plugin.projectScopes?.includes(entry.projectKey)
  )
  if (route) {
    openPluginPanelFromHost(pluginKey, 'workstreams', {
      slotId: 'workstreams-workspace',
      projectKey: route.projectKey,
      resourceId: route.workstreamId
    })
  }
}
