import { operationDigest } from './plugin-workflow-store'
import {
  availabilityQuery,
  verifyRequest,
  requestSchema,
  responseSchema
} from '../../shared/plugins/plugin-workflows'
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

function routeFor(
  caller: ValidDiscoveredPlugin,
  query: unknown,
  find: (key: string) => ValidDiscoveredPlugin | undefined,
  approved: (plugin: ValidDiscoveredPlugin) => boolean
) {
  const { pluginKey, projectKey, name, version } = availabilityQuery.parse(query)
  if (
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
    return { available: false, reason: 'not_enabled' } as const
  }
  const route = provider.manifest.contributes.provides?.find(
    (p) => p.name === name && p.version === version
  )
  if (!route) {
    return { available: false, reason: 'incompatible' } as const
  }
  if (
    !route.consumers.includes(caller.pluginKey) ||
    !provider.projectScopes?.includes(projectKey)
  ) {
    throw new Error('scope_denied')
  }

  return { available: true, route, provider } as const
}

// Route discovery never activates a provider or exposes its manifest. Dispatch
// checks the same live declaration and grants again, even just after a lookup.
export function checkAvailability(...args: Parameters<typeof routeFor>) {
  const result = routeFor(...args)
  return result.available ? { available: true } : result
}

export async function sendPluginRequest(
  caller: ValidDiscoveredPlugin,
  request: unknown,
  find: (key: string) => ValidDiscoveredPlugin | undefined,
  approved: (plugin: ValidDiscoveredPlugin) => boolean,
  ensure?: PluginWorkerController['ensure']
) {
  const { pluginKey, projectKey, name, version, input } = requestSchema.parse(request)

  if (!ensure) {
    throw new Error('scope_denied')
  }
  const resultRoute = routeFor(caller, { pluginKey, projectKey, name, version }, find, approved)
  if (!resultRoute.available) {
    return resultRoute
  }
  const { provider, route } = resultRoute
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
