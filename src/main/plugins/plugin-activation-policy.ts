import {
  getPluginActivationState,
  type PluginConsentLists
} from '../../shared/plugins/plugin-consent-state'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

export function snapshotPluginConsentLists(source: {
  getPluginConsents: () => Record<string, string>
  getDisabledPlugins: () => string[]
}): PluginConsentLists {
  return {
    pluginConsents: source.getPluginConsents(),
    disabledPlugins: source.getDisabledPlugins()
  }
}

export function pluginActivationState(
  enabled: boolean,
  plugin: ValidDiscoveredPlugin,
  lists: PluginConsentLists
) {
  if (!enabled || lists.disabledPlugins.includes(plugin.pluginKey)) {
    return 'disabled'
  }
  return getPluginActivationState(
    plugin.grantKey ?? plugin.pluginKey,
    plugin.consentFingerprint,
    lists
  )
}

export function isPluginApproved(
  enabled: boolean,
  plugin: ValidDiscoveredPlugin,
  lists: PluginConsentLists
): boolean {
  return pluginActivationState(enabled, plugin, lists) === 'approved'
}
