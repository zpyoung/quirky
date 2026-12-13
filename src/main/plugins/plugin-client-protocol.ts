import type { RpcContext } from '../runtime/rpc/core'
import { PLUGIN_CATALOG_V2_CAPABILITY } from '../../shared/host-runtime-capabilities'
import { PLUGIN_V2_CONTRACTS } from '../../shared/plugins/plugin-manifest'
import { PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES } from '../../shared/plugins/plugin-panel-bridge'
import { MOBILE_PANEL_BRIDGE_MAX_CHARS } from '../../shared/plugins/mobile-plugin-panel-wire'
import type { PluginListEntry } from './plugin-list-projection'

export function pluginClientApi(
  context: Pick<RpcContext, 'clientKind' | 'clientCapabilities' | 'pairedDeviceId' | 'clientId'>
) {
  const peer = context.clientKind || context.pairedDeviceId || context.clientId
  return peer && !context.clientCapabilities?.includes(PLUGIN_CATALOG_V2_CAPABILITY) ? 1 : 2
}
export function protocolForHost(api2: boolean) {
  return {
    majors: api2 ? [1, 2] : [1],
    contracts: api2 ? Object.fromEntries(PLUGIN_V2_CONTRACTS) : {},
    slots: api2 ? ['workspace', 'status', 'issue', 'settings'] : [],
    reload: api2,
    panelBytes: PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
    mobileMessageChars: MOBILE_PANEL_BRIDGE_MAX_CHARS
  }
}
export function peerCatalog(rows: PluginListEntry[], context: RpcContext): PluginListEntry[] {
  if (!context.clientKind && !context.pairedDeviceId && !context.clientId) {
    return rows
  }
  const legacy = pluginClientApi(context) === 1
  return rows.map((row) => {
    const restricted = legacy && row.pluginApi === 2
    const panels = restricted ? row.panels.filter((p) => p.clientApi === 1) : row.panels
    return {
      ...row,
      panels,
      commands: restricted ? [] : row.commands,
      slots: legacy ? undefined : row.slots,
      developmentFolder: undefined,
      source: undefined,
      tracking: undefined,
      services: [],
      vmRecipes: [],
      consentSnapshot: null,
      consentFingerprint: null,
      error: undefined,
      reloadError: undefined
    }
  })
}
