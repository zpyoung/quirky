import { createHash } from 'node:crypto'
import { fingerprintPluginConsent } from '../../shared/plugins/plugin-consent-fingerprint'
import type { PluginInstallSource } from '../../shared/plugins/plugin-install-lockfile'
import { developmentIdentity } from './plugin-dev-build'
import type { DiscoveredPlugin, ValidDiscoveredPlugin } from './plugin-discovery'
export function installedNamespace(source: PluginInstallSource) {
  const namespace =
    source.kind === 'git'
      ? [source.kind, source.url]
      : source.kind === 'marketplace'
        ? [source.kind, source.marketplace.url, source.plugin.url]
        : source
  return createHash('sha256').update(JSON.stringify(namespace)).digest('hex')
}
export function authorizeSource(
  plugin: ValidDiscoveredPlugin,
  origin: string,
  options: { projectId?: string; api2?: boolean }
): DiscoveredPlugin {
  if (plugin.manifest.pluginApi === 2) {
    const { requires, contributes } = plugin.manifest
    const scoped =
      Object.keys(requires ?? {}).find(
        (key) => !['commands', 'storage', 'services'].includes(key)
      ) ?? (contributes.exports?.length ? 'exports' : null)
    if (!options.api2 || (scoped && !options.projectId)) {
      const { pluginKey, rootDir, isDev } = plugin
      const error = options.api2
        ? `unsupported_contract: ${scoped}@1 requires a project grant`
        : 'pluginApi 2 is disabled'
      return { pluginKey, rootDir, isDev, error }
    }
    if (scoped) {
      plugin.projectId = options.projectId
    }
  }
  if (plugin.isDev) {
    plugin.grantKey = `dev.${developmentIdentity(origin)}`
  }
  plugin.consentFingerprint = fingerprintPluginConsent(
    { ...plugin.manifest, pluginApi: 2 },
    JSON.stringify([
      plugin.pluginKey,
      plugin.manifest.pluginApi,
      origin,
      plugin.projectId,
      plugin.consentContentHash,
      plugin.manifest.contributes.slots,
      plugin.manifest.contributes.services,
      plugin.manifest.contributes.jobs,
      plugin.manifest.contributes.calls,
      plugin.manifest.contributes.exports,
      plugin.manifest.contributes.panelCommands
    ])
  )
  return plugin
}
