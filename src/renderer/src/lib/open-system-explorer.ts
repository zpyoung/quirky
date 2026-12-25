import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import {
  SYSTEM_EXPLORER,
  type SystemExplorerPlace
} from '../../../shared/behavior-review/system-explorer'
import { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { readPluginPanelSource } from '../../../shared/plugins/plugin-search'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { openPluginSearchResult } from './open-plugin-search-result'

/** Opens a comparison in the explorer of the host that made it. False when that can't be done. */
export async function openSystemExplorer(
  target: RuntimeClientTarget,
  { projectKey, resourceId }: SystemExplorerPlace
): Promise<boolean> {
  const plugins: unknown =
    target.kind === 'local'
      ? usePluginPanelsStore.getState().plugins
      : await callRuntimeRpc(target, 'plugins.list').catch(() => null)
  const source = readPluginPanelSource(Array.isArray(plugins) ? plugins : [], SYSTEM_EXPLORER)
  if (!source) {
    return false
  }
  const hostId =
    target.kind === 'local'
      ? LOCAL_EXECUTION_HOST_ID
      : toRuntimeExecutionHostId(target.environmentId)
  const workspaces = useAppStore.getState().allWorktrees()
  const item = { projectKey, route: resourceId }
  return openPluginSearchResult({ source, hostId, item }, workspaces) === 'opened'
}
