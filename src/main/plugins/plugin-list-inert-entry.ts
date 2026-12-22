import { PLUGIN_CAPABILITY_DESCRIPTIONS } from '../../shared/plugins/plugin-capabilities'
import type { PluginManifest } from '../../shared/plugins/plugin-manifest'
import type { InvalidDiscoveredPlugin } from './plugin-discovery'
import type { PluginListEntry } from './plugin-list-projection'

function inertEntry(pluginKey: string, isDev: boolean) {
  return {
    pluginKey,
    consentFingerprint: null,
    consentSnapshot: null,
    needsReconsent: false,
    isDev,
    official: false,
    bundled: false,
    panels: [],
    commands: [],
    services: [],
    hasWorker: false,
    vmRecipes: [],
    restarts: 0
  }
}

export function invalidPluginListEntry(
  plugin: InvalidDiscoveredPlugin,
  index: number
): PluginListEntry {
  // Why: invalid dev paths can contain private absolute desktop paths;
  // never project those as identity over desktop/serve transports.
  const fallbackKey = plugin.pluginKey ?? `invalid-development-plugin-${index + 1}`
  return {
    ...inertEntry(fallbackKey, plugin.isDev),
    name: fallbackKey,
    version: '0.0.0',
    publisher: '',
    status: 'invalid',
    error: plugin.error,
    capabilities: []
  }
}

/** A healthy plugin waiting for its grant; `pending` so clients unaware of the flag still list it. */
export function ungrantedPluginListEntry(
  pluginKey: string,
  manifest: PluginManifest,
  isDev: boolean
): PluginListEntry {
  return {
    ...inertEntry(pluginKey, isDev),
    name: manifest.name,
    version: manifest.version,
    publisher: manifest.publisher,
    ...(manifest.description ? { description: manifest.description } : {}),
    status: 'pending',
    needsProjectGrants: true,
    ...(manifest.pluginApi === 2 ? { pluginApi: manifest.pluginApi } : {}),
    capabilities: manifest.capabilities.map((capability) => ({
      kind: capability.kind,
      description: PLUGIN_CAPABILITY_DESCRIPTIONS[capability.kind]
    }))
  }
}
