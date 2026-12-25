import { randomUUID } from 'node:crypto'
import { HOST_REQUEST_CONSUMER } from '../../shared/plugins/plugin-request-manifest'
import { PLUGIN_V2_CONTRACTS } from '../../shared/plugins/plugin-manifest'
import type { PluginCapabilityKind } from '../../shared/plugins/plugin-capabilities'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerSpawnSpec } from './plugin-worker-startup'

export function buildPluginWorkerSpawnSpec(
  plugin: ValidDiscoveredPlugin,
  grantedCapabilities: readonly PluginCapabilityKind[]
): PluginWorkerSpawnSpec {
  if (!plugin.manifest.main) {
    throw new Error(`plugin ${plugin.pluginKey} has no worker entry`)
  }
  return {
    pluginKey: plugin.pluginKey,
    rootDir: plugin.rootDir,
    mainEntry: plugin.manifest.main,
    ...(plugin.manifest.pluginApi === 2
      ? {
          prepare: {
            readOnly: [
              ...new Set([
                ...(plugin.manifest.contributes.panelCommands ?? [])
                  .filter(
                    (c) => c.access === 'read' || c.access === 'projects' || c.access === 'search'
                  )
                  .map((c) => c.id),
                ...(plugin.manifest.contributes.exports ?? []).map((e) => e.command),
                ...(plugin.manifest.contributes.liveResources ?? []).map((r) => r.handler),
                // The host asks these for people who only look, so they can't change anything.
                ...(plugin.manifest.contributes.provides ?? [])
                  .filter((p) => p.consumers.includes(HOST_REQUEST_CONSUMER))
                  .map((p) => p.handler)
              ])
            ],
            activationId: plugin.generation ?? randomUUID(),
            events: plugin.manifest.contributes.events.map((e) => e.on),
            workflows: plugin.manifest.contributes.chatWorkflows?.map((w) => w.handler),
            commands: [
              ...(plugin.manifest.contributes.provides ?? []).map((p) => p.handler),
              ...(plugin.manifest.contributes.liveResources ?? []).map((r) => r.handler),
              ...plugin.manifest.contributes.commands.filter((c) => !c.openPanel).map((c) => c.id),
              ...(plugin.manifest.contributes.chatWorkflows ?? []).map((w) => w.handler)
            ],
            contracts: Object.fromEntries(PLUGIN_V2_CONTRACTS)
          }
        }
      : {}),
    // Dev plugins keep one root across manifest edits; include the parsed
    // manifest so hot reload cannot reuse a worker with stale contributions.
    manifestRevision: JSON.stringify(plugin.manifest),
    runtimeRevision: plugin.runtimeRevision,
    ...(plugin.marker && plugin.grantKey ? { bundleScope: plugin.consentFingerprint } : {}),
    grantedCapabilities
  }
}

export function pluginWorkerSpawnSpecsEqual(
  left: PluginWorkerSpawnSpec,
  right: PluginWorkerSpawnSpec
): boolean {
  if (
    left.pluginKey !== right.pluginKey ||
    left.rootDir !== right.rootDir ||
    left.mainEntry !== right.mainEntry ||
    left.runtimeRevision !== right.runtimeRevision ||
    left.manifestRevision !== right.manifestRevision
  ) {
    return false
  }
  const leftCapabilities = [...left.grantedCapabilities].sort()
  const rightCapabilities = [...right.grantedCapabilities].sort()
  return (
    leftCapabilities.length === rightCapabilities.length &&
    leftCapabilities.every((capability, index) => capability === rightCapabilities[index])
  )
}
