import { createHash } from 'node:crypto'
import { fingerprintPluginConsent } from '../../shared/plugins/plugin-consent-fingerprint'
import type { PluginInstallSource } from '../../shared/plugins/plugin-install-lockfile'
import { developmentIdentity } from './plugin-dev-build'
import type { DiscoveredPlugin, ValidDiscoveredPlugin } from './plugin-discovery'
import { currentProjectGrants, type ProjectGrantsSource } from './plugin-project-scopes'
const UNSCOPED_CONTRACTS = [
  'commands',
  'storage',
  'services',
  'chat.workflows',
  'panels.shortcuts',
  'agentHarness',
  'agentHarness.durable',
  'chatView'
]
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
  options: { projectId?: string; projectGrants?: ProjectGrantsSource }
): DiscoveredPlugin {
  if (plugin.manifest.pluginApi === 2) {
    const { requires, contributes } = plugin.manifest
    if (requires?.projects || requires?.profile) {
      const keys = currentProjectGrants(options.projectGrants)[plugin.pluginKey]
      if (!keys?.length) {
        const { pluginKey, rootDir, isDev, manifest, contentHash } = plugin
        return {
          pluginKey,
          rootDir,
          isDev,
          error: 'unsupported_contract: explicit project grants required',
          needsProjectGrants: { manifest, contentHash }
        }
      }
      plugin.projectScopes = [...new Set(keys)].sort()
    }
    const scoped =
      Object.keys(requires ?? {}).find((key) => !UNSCOPED_CONTRACTS.includes(key)) ??
      (contributes.exports?.length ? 'exports' : null)
    if (plugin.projectScopes) {
      plugin.projectId = `scope:${createHash('sha256').update(JSON.stringify(plugin.projectScopes)).digest('hex')}`
    } else if (scoped && !options.projectId) {
      const { pluginKey, rootDir, isDev } = plugin
      const error = `unsupported_contract: ${scoped}@1 requires a project grant`
      return { pluginKey, rootDir, isDev, error }
    }
    if (scoped && !plugin.projectScopes) {
      plugin.projectId = options.projectId
    }
  }
  if (plugin.isDev) {
    plugin.grantKey = `dev.${developmentIdentity(origin)}`
  }
  const { commands, panels, keybindings } = plugin.manifest.contributes
  const shortcuts = commands.filter((command) => command.openPanel)
  // API 2 navigation is fully described by the approved manifest. Keep the
  // immutable tree hash for integrity checks on each development generation.
  const navigation =
    plugin.manifest.pluginApi === 2 && shortcuts.length
      ? {
          shortcuts,
          keybindings,
          panels: panels.filter(
            (panel) =>
              panel.dock ||
              panel.badge ||
              shortcuts.some((command) => command.openPanel === panel.id)
          )
        }
      : undefined
  const fingerprint = (projectId: string | undefined) =>
    fingerprintPluginConsent(
      { ...plugin.manifest, pluginApi: 2 },
      JSON.stringify([
        plugin.pluginKey,
        plugin.manifest.pluginApi,
        origin,
        projectId,
        plugin.isDev && navigation ? navigation : plugin.consentContentHash,
        ...(!plugin.isDev && navigation ? [navigation] : []),
        plugin.manifest.contributes.slots,
        plugin.manifest.contributes.services,
        plugin.manifest.contributes.jobs,
        plugin.manifest.contributes.calls,
        plugin.manifest.contributes.exports,
        plugin.manifest.contributes.panelCommands,
        ...(plugin.manifest.requires?.['projects.relatedReads'] === 1
          ? ['projects.relatedReads@1']
          : []),
        ...(plugin.manifest.contributes.provides || plugin.manifest.contributes.requests
          ? [plugin.manifest.contributes.provides, plugin.manifest.contributes.requests]
          : []),
        ...(plugin.manifest.contributes.liveResources ||
        plugin.manifest.contributes.liveResourceReads
          ? [
              {
                liveResources: plugin.manifest.contributes.liveResources,
                liveResourceReads: plugin.manifest.contributes.liveResourceReads
              }
            ]
          : []),
        ...(plugin.manifest.contributes.tools ? [plugin.manifest.contributes.tools] : []),
        ...(plugin.manifest.contributes.avatarActions || plugin.manifest.contributes.botActions
          ? [
              {
                avatar: plugin.manifest.contributes.avatarActions,
                avatarRead: plugin.manifest.contributes.avatarReadActions,
                avatarCreate: plugin.manifest.contributes.avatarCreateActions,
                avatarStatus: plugin.manifest.contributes.avatarStatusActions,
                avatarPreview: plugin.manifest.contributes.avatarPreviewActions,
                bot: plugin.manifest.contributes.botActions
              }
            ]
          : []),
        ...(plugin.manifest.contributes.chatWorkflows
          ? [plugin.manifest.contributes.chatWorkflows]
          : [])
      ])
    )
  plugin.consentFingerprint = fingerprint(plugin.projectId)
  // Lets an owner's grant edit prove that nothing else about the reviewed plugin changed.
  plugin.grantlessFingerprint = plugin.projectScopes
    ? fingerprint(undefined)
    : plugin.consentFingerprint
  return plugin
}
