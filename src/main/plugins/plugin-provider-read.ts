import { HOST_REQUEST_CONSUMER } from '../../shared/plugins/plugin-request-manifest'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { responseSchema } from '../../shared/plugins/plugin-workflows'
import { PluginReadProviderParams } from '../../shared/rpc-contract/plugins-params'
import { deviceGrants } from './plugin-device-grants'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { isUnchangedPlugin } from './plugin-requests'
import { projectOfWorkspace, type ProjectIdentities } from './plugin-project-scopes'
import type { PluginWorkerController } from './plugin-worker-controller'

/** Someone the host's own transport named. A plugin asks through `requests.send` instead. */
export type ProviderReader = {
  kind: Extract<PluginInvocation['kind'], 'desktop' | 'local-cli' | 'paired-device'>
  subject: string
}

/**
 * Reads from a provider that lists the host itself among its consumers, for a window, the CLI or a
 * paired device. The host holds no data of its own here, so each read checks every grant again.
 */
export function createProviderReader(
  whenReady: () => Promise<void>,
  approved: (key: string) => ValidDiscoveredPlugin | null,
  ensure: PluginWorkerController['ensure'],
  catalog: () => Promise<ProjectIdentities | undefined>
) {
  /** An unknown workspace and one in a refused project fail alike, so neither is confirmed. */
  const projectOf = async (workspace: string) => {
    const identities = await catalog().catch(() => {
      // The cause could name a path on this host.
      throw new Error('workspace_unavailable')
    })
    const owner = identities && projectOfWorkspace(workspace, identities)
    if (!owner) {
      throw new Error('scope_denied')
    }
    return owner
  }
  return async (request: unknown, reader: ProviderReader) => {
    await whenReady()
    const { pluginKey, name, version, input, ...place } = PluginReadProviderParams.parse(request)
    const projectKey = place.projectKey ?? (await projectOf(place.workspace ?? ''))
    const permitted = () =>
      reader.kind !== 'paired-device' ||
      deviceGrants(reader.subject, pluginKey).includes(projectKey)
    // First, so a device without a grant can't learn which plugins this host has.
    if (!permitted()) {
      throw new Error('scope_denied')
    }
    const provider = approved(pluginKey)
    if (!provider) {
      return { available: false, reason: 'not_enabled' } as const
    }
    if (!provider.projectScopes?.includes(projectKey)) {
      throw new Error('scope_denied')
    }
    const { provides = [] } = provider.manifest.contributes
    const route = provides.find((one) => one.name === name && one.version === version)
    if (!route) {
      return { available: false, reason: 'incompatible' } as const
    }
    if (!route.consumers.includes(HOST_REQUEST_CONSUMER)) {
      throw new Error('scope_denied')
    }
    const check = () => {
      if (!permitted()) {
        throw new Error('scope_denied')
      }
      if (!isUnchangedPlugin(provider, approved(pluginKey), projectKey)) {
        throw new Error('stale_generation')
      }
    }
    const worker = await ensure(provider)
    check()
    const result = await worker.invokeCommand(route.handler, input, {
      kind: reader.kind,
      subject: reader.subject,
      projectKeys: [projectKey]
    })
    check()
    return responseSchema.parse({ available: true, result })
  }
}
