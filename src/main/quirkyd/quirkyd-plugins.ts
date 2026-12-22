import { join } from 'node:path'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import { bindPluginOwner, pluginOwnerOptions } from '../plugins/plugin-owner'
import { installPluginAgentHost } from '../plugins/plugin-agent-host'
import { PluginService } from '../plugins/plugin-service'

export function startQuirkydPlugins(
  store: Store,
  runtime: QuirkyRuntimeService,
  userDataPath: string,
  hostVersion: string
) {
  const plugins = new PluginService({
    ...pluginOwnerOptions(store, runtime, userDataPath, hostVersion),
    hostEntryPath: join(__dirname, 'plugin-host-entry.js')
  })
  plugins.setRuntimeDelegate(runtime)
  runtime.declarePluginApprovalsHeadless()
  bindPluginOwner(store, plugins)
  installPluginAgentHost(plugins)
  const report = () => console.warn('[plugins] Could not initialize headless plugin services')
  void plugins.initialize().catch(report)
  const unsubscribe = store.onSettingsChanged((updates) => {
    if (
      updates.pluginSystemEnabled !== undefined ||
      updates.devPluginPaths !== undefined ||
      updates.disabledPlugins !== undefined ||
      updates.pluginConsents !== undefined ||
      updates.pluginApprovals !== undefined ||
      updates.chatViewByAgent !== undefined ||
      updates.pluginViewsOff !== undefined
    ) {
      void plugins.refresh().catch(report)
    }
  })
  return async () => {
    unsubscribe()
    setPluginServiceForRpc(null)
    plugins.setRuntimeDelegate(null)
    await plugins.dispose()
  }
}
