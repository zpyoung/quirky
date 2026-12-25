import { HOST_REQUEST_CONSUMER } from '../../shared/plugins/plugin-request-manifest'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { responseSchema } from '../../shared/plugins/plugin-workflows'
import { PluginReadProviderParams } from '../../shared/rpc-contract/plugins-params'
import { pairedDeviceError } from './paired-resource-redaction'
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

function permits({ kind, subject }: ProviderReader, pluginKey: string, projectKey: string) {
  return kind !== 'paired-device' || deviceGrants(subject, pluginKey).includes(projectKey)
}

type ProviderRoute = { pluginKey: string; projectKey: string; name: string; version: number }

function routeTo(
  { pluginKey, projectKey, name, version }: ProviderRoute,
  reader: ProviderReader,
  approved: (key: string) => ValidDiscoveredPlugin | null
) {
  // First, so a device without a grant can't learn which plugins this host has.
  if (!permits(reader, pluginKey, projectKey)) {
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
  return { available: true, provider, route } as const
}

/**
 * Reads from a provider that lists the host itself among its consumers, for a window, the CLI or a
 * paired device. The host holds no data of its own here, so each read checks every grant again.
 */
export function createProviderReads(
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
  /**
   * Whether a reader may ask right now, without asking. The host checks this before it hands out an
   * answer it kept. Another `revision` means that another version of the provider would answer.
   */
  const check = async (request: ProviderRoute, reader: ProviderReader) => {
    await whenReady()
    const found = routeTo(request, reader, approved)
    if (!found.available) {
      return found
    }
    const { generation, contentHash, consentFingerprint, revision } = found.provider
    return {
      available: true,
      revision: JSON.stringify([generation, contentHash, consentFingerprint, revision])
    } as const
  }
  const read = async (request: unknown, reader: ProviderReader) => {
    await whenReady()
    const { pluginKey, name, version, input, ...place } = PluginReadProviderParams.parse(request)
    const projectKey = place.projectKey ?? (await projectOf(place.workspace ?? ''))
    const found = routeTo({ pluginKey, projectKey, name, version }, reader, approved)
    if (!found.available) {
      return found
    }
    const { provider, route } = found
    const recheck = () => {
      if (!permits(reader, pluginKey, projectKey)) {
        throw new Error('scope_denied')
      }
      if (!isUnchangedPlugin(provider, approved(pluginKey), projectKey)) {
        throw new Error('stale_generation')
      }
    }
    const worker = await ensure(provider)
    recheck()
    const result = await worker
      .invokeCommand(route.handler, input, {
        kind: reader.kind,
        subject: reader.subject,
        projectKeys: [projectKey]
      })
      .catch((error: unknown) => {
        throw reader.kind === 'paired-device' ? pairedDeviceError(error) : error
      })
    recheck()
    return responseSchema.parse({ available: true, result })
  }
  return { check, read }
}
