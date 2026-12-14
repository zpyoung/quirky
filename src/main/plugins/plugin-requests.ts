import { operationDigest } from './plugin-workflow-store'
import { verifyRequest, requestSchema, responseSchema } from '../../shared/plugins/plugin-workflows'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerController } from './plugin-worker-controller'

function authority(
  caller: ValidDiscoveredPlugin,
  provider: ValidDiscoveredPlugin,
  project: string,
  name: string,
  version: number
) {
  return operationDigest([
    project,
    name,
    version,
    ...[caller, provider].map((p) => [
      p.pluginKey,
      p.consentFingerprint,
      p.contentHash,
      p.revision ?? null
    ])
  ])
}

export function verifyPluginRequest(
  provider: ValidDiscoveredPlugin,
  request: unknown,
  find: (key: string) => ValidDiscoveredPlugin | undefined,
  approved: (plugin: ValidDiscoveredPlugin) => boolean
) {
  const { consumer, projectKey, name, version, authority: token } = verifyRequest.parse(request)
  const caller = find(consumer)
  return Boolean(
    caller &&
    approved(caller) &&
    approved(provider) &&
    caller.projectScopes?.includes(projectKey) &&
    provider.projectScopes?.includes(projectKey) &&
    caller.manifest.contributes.requests?.some(
      (r) => r.pluginKey === provider.pluginKey && r.name === name && r.version === version
    ) &&
    provider.manifest.contributes.provides?.some(
      (p) => p.name === name && p.version === version && p.consumers.includes(consumer)
    ) &&
    authority(caller, provider, projectKey, name, version) === token
  )
}

export async function sendPluginRequest(
  caller: ValidDiscoveredPlugin,
  request: unknown,
  find: (key: string) => ValidDiscoveredPlugin | undefined,
  approved: (plugin: ValidDiscoveredPlugin) => boolean,
  ensure?: PluginWorkerController['ensure']
) {
  const { pluginKey, projectKey, name, version, input } = requestSchema.parse(request)
  if (
    !ensure ||
    !approved(caller) ||
    caller.pluginKey === pluginKey ||
    !caller.projectScopes?.includes(projectKey) ||
    !caller.manifest.contributes.requests?.some(
      (r) => r.pluginKey === pluginKey && r.name === name && r.version === version
    )
  ) {
    throw new Error('scope_denied')
  }
  const provider = find(pluginKey)
  if (!provider || !approved(provider)) {
    return { available: false, reason: 'not_enabled' }
  }
  const route = provider.manifest.contributes.provides?.find(
    (p) => p.name === name && p.version === version
  )
  if (!route) {
    return { available: false, reason: 'incompatible' }
  }
  if (
    !route.consumers.includes(caller.pluginKey) ||
    !provider.projectScopes?.includes(projectKey)
  ) {
    throw new Error('scope_denied')
  }
  const check = () => {
    for (const plugin of [caller, provider]) {
      const current = find(plugin.pluginKey)
      if (
        !current ||
        current.generation !== plugin.generation ||
        !approved(current) ||
        !current.projectScopes?.includes(projectKey)
      ) {
        throw new Error('stale_generation')
      }
    }
  }
  const worker = await ensure(provider)
  check()
  const result = await worker.invokeCommand(route.handler, input, {
    authority: authority(caller, provider, projectKey, name, version),
    subject: caller.pluginKey,
    kind: 'plugin',
    projectKeys: [projectKey]
  })
  check()
  return responseSchema.parse({ available: true, result })
}
