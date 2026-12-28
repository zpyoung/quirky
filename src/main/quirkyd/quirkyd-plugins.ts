import { join } from 'node:path'
import type { Store } from '../persistence'
import { openChatsWithSavedWork } from '../pi-durable/durable-saved-work-startup'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import { bindPluginOwner, pluginOwnerOptions } from '../plugins/plugin-owner'
import { installPluginAgentHost } from '../plugins/plugin-agent-host'
import { PluginService } from '../plugins/plugin-service'
import { bootstrapBundledPlugins } from '../plugins/plugin-bundled-bootstrap'
import { PluginBundledBootstrapCoordinator } from '../plugins/plugin-bundled-bootstrap-coordinator'
import { requestBundledPlugins } from '../plugins/plugin-bundled-bootstrap-request'
import { QUIRKYD_BUNDLED_PLUGINS_FILENAME } from '../../shared/quirkyd-artifacts'
import { resolveQuirkydInstallRoot } from './quirkyd-app-paths'
import { unpackQuirkydBundledPlugins } from './quirkyd-bundled-plugins'

export function startQuirkydPlugins(
  store: Store,
  runtime: QuirkyRuntimeService,
  userDataPath: string,
  hostVersion: string,
  bundledArchivePath = join(resolveQuirkydInstallRoot(), QUIRKYD_BUNDLED_PLUGINS_FILENAME)
) {
  const plugins = new PluginService({
    ...pluginOwnerOptions(store, runtime, userDataPath, hostVersion),
    hostEntryPath: join(__dirname, 'plugin-host-entry.js')
  })
  plugins.setRuntimeDelegate(runtime)
  runtime.declarePluginApprovalsHeadless()
  const bundled = new PluginBundledBootstrapCoordinator({
    root: join(userDataPath, 'bundled-plugin-source'),
    userDataPath,
    hostVersion,
    isEnabled: () => store.getSettings().pluginSystemEnabled === true,
    refreshPlugins: () => plugins.refresh(),
    bootstrap: async (request) => {
      await unpackQuirkydBundledPlugins(bundledArchivePath, request.root)
      return bootstrapBundledPlugins(request)
    }
  })
  let bootstrapping: Promise<unknown> = Promise.resolve()
  const bootstrap = (): Promise<string[]> => {
    const run = requestBundledPlugins(bundled)
    bootstrapping = run
    return run
  }
  const stopProjectGrants = bindPluginOwner(store, plugins, bootstrap)
  installPluginAgentHost(plugins)
  const stopLookingForSavedWork = openChatsWithSavedWork({
    stateDirectory: getProfileUserDataPath(),
    openChatHost: () => runtime.prepareStructuredAgentSessionStartupRestoration()
  })
  const report = () => console.warn('[plugins] Could not initialize headless plugin services')
  void plugins.initialize().catch(report)
  void bootstrap()
  const unsubscribe = store.onSettingsChanged((updates) => {
    if (updates.pluginSystemEnabled === true) {
      void bootstrap()
    }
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
    stopProjectGrants()
    stopLookingForSavedWork()
    await bootstrapping
    setPluginServiceForRpc(null)
    plugins.setRuntimeDelegate(null)
    await plugins.dispose()
  }
}
