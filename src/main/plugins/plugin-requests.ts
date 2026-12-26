import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import type { SessionLaunchParams } from '../../shared/plugins/session-operations'
import { operationDigest } from './plugin-workflow-store'
import {
  availabilityQuery,
  verifyRequest,
  requestSchema,
  responseSchema
} from '../../shared/plugins/plugin-workflows'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerController } from './plugin-worker-controller'
import type { LoopWorkCause } from '../fork-loops/loop-nested-start'

// Only the host carries this guard. Worker input cannot mint a dependency grant.
export type RequestDependency = (target: {
  pluginKey: string
  name: string
  version: number
  projectKey: string
}) => void
export type AgentChat = { sessionId: string; workspaceId: string }
export type RequestScope = {
  check: () => void
  /** Who the running command is for, as the host authenticated it. */
  caller?: PluginInvocation
  dependency?: RequestDependency
  /** The chat whose agent runs the command. The plugin never learns it. */
  chat?: AgentChat
  authorizeSessionLaunch?: (params: SessionLaunchParams) => Promise<SessionLaunchParams>
  /** The loop that pays for what the command starts. The plugin never learns it. */
  loopWork?: LoopWorkCause
}

/** Whether a plugin is the one that a request started with, and still has its project. */
export function isUnchangedPlugin(
  plugin: ValidDiscoveredPlugin,
  current: ValidDiscoveredPlugin | null,
  projectKey: string
): boolean {
  return (
    !!current &&
    current.generation === plugin.generation &&
    current.consentFingerprint === plugin.consentFingerprint &&
    current.contentHash === plugin.contentHash &&
    current.revision === plugin.revision &&
    !!current.projectScopes?.includes(projectKey)
  )
}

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

/** Throws once one of these plugins was reloaded, changed, disabled or lost the project. */
export function requireUnchangedPlugins(
  plugins: ValidDiscoveredPlugin[],
  projectKey: string,
  find: (key: string) => ValidDiscoveredPlugin | undefined,
  approved: (plugin: ValidDiscoveredPlugin) => boolean
) {
  for (const plugin of plugins) {
    const current = find(plugin.pluginKey)
    if (!current || !approved(current) || !isUnchangedPlugin(plugin, current, projectKey)) {
      throw new Error('stale_generation')
    }
  }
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
  ensure?: PluginWorkerController['ensure'],
  scope?: RequestScope,
  providerScope?: RequestScope
) {
  const { pluginKey, projectKey, name, version, input } = requestSchema.parse(request)

  scope?.check()
  scope?.dependency?.({ pluginKey, projectKey, name, version })
  if (!ensure) {
    throw new Error('scope_denied')
  }
  const resultRoute = routeFor(caller, { pluginKey, projectKey, name, version }, find, approved)
  if (!resultRoute.available) {
    return resultRoute
  }
  const { provider, route } = resultRoute
  const check = () => {
    scope?.check()
    scope?.dependency?.({ pluginKey, projectKey, name, version })
    requireUnchangedPlugins([caller, provider], projectKey, find, approved)
  }
  // Only the initiating command may opt in. A dependency cannot grant another hop.
  const dependencies =
    !scope?.dependency &&
    caller.manifest.contributes.requests?.find(
      (r) => r.pluginKey === pluginKey && r.name === name && r.version === version
    )?.dependencies
  const dependency: RequestDependency = (target) => {
    check()
    if (
      target.projectKey !== projectKey ||
      target.pluginKey === caller.pluginKey ||
      !dependencies ||
      !dependencies.some(
        (d) =>
          d.pluginKey === target.pluginKey && d.name === target.name && d.version === target.version
      )
    ) {
      throw new Error('scope_denied')
    }
  }
  check()
  const worker = await ensure(provider)
  check()
  const invocation = {
    authority: authority(caller, provider, projectKey, name, version),
    subject: caller.pluginKey,
    kind: 'plugin' as const,
    projectKeys: [projectKey]
  }
  const result = providerScope
    ? await worker.invokeCommand(
        route.handler,
        input,
        invocation,
        dependencies ? dependency : undefined,
        providerScope
      )
    : dependencies
      ? await worker.invokeCommand(route.handler, input, invocation, dependency)
      : await worker.invokeCommand(route.handler, input, invocation)
  check()
  return responseSchema.parse({ available: true, result })
}
