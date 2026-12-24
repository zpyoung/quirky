import {
  LIVE_RESOURCE_CONTRACT,
  RESOURCE_ADDRESS_VERSION,
  readProviderFrame,
  readResourceAddress,
  resolveResourceVersion,
  type LiveResourceRead,
  type ResourceAddress,
  type ResourceLocator,
  type ResourceProviderRequest
} from '../../packages/plugin-sdk/live-resources'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  liveResourceOpenParams,
  liveResourceOpenResult,
  type LiveResourceOpenResult
} from '../../shared/plugins/live-resources'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { holdsProjectGrant, type ProjectGrantsSource } from './plugin-project-scopes'
import { requireUnchangedPlugins } from './plugin-requests'
import type { PluginWorkerController } from './plugin-worker-controller'

/** How long a reader may show an answer before it has to prove its access again. */
export const LIVE_RESOURCE_READ_TTL_MS = 5 * 60_000

export type LiveResourcePorts = {
  find: (key: string) => ValidDiscoveredPlugin | undefined
  approved: (plugin: ValidDiscoveredPlugin) => boolean
  ensure?: PluginWorkerController['ensure']
  projectGrants?: ProjectGrantsSource
}

type Unavailable = Extract<LiveResourceOpenResult, { status: 'unavailable' }>

function unavailable(reason: Unavailable['reason']): Unavailable {
  return { status: 'unavailable', reason }
}

function declaredRead(
  reader: ValidDiscoveredPlugin,
  { provider, type }: ResourceLocator
): LiveResourceRead {
  const read = reader.manifest.contributes.liveResourceReads?.find(
    (candidate) => candidate.pluginKey === provider && candidate.type === type
  )
  if (!read) {
    throw new Error('scope_denied')
  }
  return read
}

function readTarget(
  resource: ReturnType<typeof liveResourceOpenParams.parse>['resource']
): { locator: ResourceLocator; saved: ResourceAddress | null } | null {
  if (!('version' in resource)) {
    return { locator: resource, saved: null }
  }
  const reading = readResourceAddress(resource)
  if (reading.ok) {
    return { locator: reading.address, saved: reading.address }
  }
  if (reading.reason === 'malformed') {
    throw new Error('invalid_resource_address')
  }
  return null
}

/**
 * Reads one resource from the plugin that owns it. Both grants are checked again on every call,
 * before and after the provider runs, so a saved address or a cursor never stands in for access.
 */
export async function openLiveResource(
  reader: ValidDiscoveredPlugin,
  input: unknown,
  ports: LiveResourcePorts,
  checkCaller: () => void
): Promise<LiveResourceOpenResult> {
  const { projectKey, resource, since } = liveResourceOpenParams.parse(input)
  const { find, approved, ensure, projectGrants } = ports
  checkCaller()
  if (!approved(reader) || !holdsProjectGrant(reader, projectKey, projectGrants)) {
    throw new Error('scope_denied')
  }
  const target = readTarget(resource)
  if (!target) {
    return unavailable('unsupported_version')
  }
  const { locator, saved } = target
  const { schemas } = declaredRead(reader, locator)
  if (saved && saved.projectKey !== projectKey) {
    throw new Error('scope_denied')
  }
  if (saved && saved.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return unavailable('wrong_host')
  }

  const provider = find(locator.provider)
  if (!provider || !approved(provider)) {
    return unavailable('not_enabled')
  }
  const offered = provider.manifest.contributes.liveResources?.find(
    ({ type }) => type === locator.type
  )
  if (!offered) {
    return unavailable('not_provided')
  }
  if (
    !ensure ||
    !offered.consumers.includes(reader.pluginKey) ||
    !holdsProjectGrant(provider, projectKey, projectGrants)
  ) {
    throw new Error('scope_denied')
  }
  const version = resolveResourceVersion(saved, offered, {
    contracts: [reader.manifest.requires?.liveResources ?? 0],
    schemas
  })
  if (!version.ok) {
    return unavailable(version.reason)
  }
  const { schema, fields } = version

  const check = () => {
    checkCaller()
    const plugins = [reader, provider]
    if (!plugins.every((plugin) => holdsProjectGrant(plugin, projectKey, projectGrants))) {
      throw new Error('scope_denied')
    }
    requireUnchangedPlugins(plugins, projectKey, find, approved)
  }
  const refuseProvider = (reason: string) => {
    console.warn(
      `[plugin-live-resources] ${provider.pluginKey} could not serve ${locator.type}: ${reason}`
    )
    return unavailable('provider_failed')
  }
  const request: ResourceProviderRequest = {
    type: locator.type,
    key: locator.key,
    schema,
    // A cursor counts changes to one schema version's records, so it can't cross over.
    since: since?.schema === schema ? since : null
  }
  let answer: unknown
  try {
    const worker = await ensure(provider)
    check()
    answer = await worker.invokeCommand(offered.handler, request, {
      kind: 'plugin',
      subject: reader.pluginKey,
      projectKeys: [projectKey]
    })
  } catch {
    check()
    // Its message could quote paths or records the reader may not see.
    return refuseProvider('handler_failed')
  }
  check()

  const reading = readProviderFrame(answer, { schema, fields, since: request.since })
  if (!reading.ok) {
    return refuseProvider(reading.reason)
  }
  if (reading.frame.kind === 'missing') {
    return unavailable('missing')
  }
  const envelope = {
    contract: LIVE_RESOURCE_CONTRACT,
    address: {
      version: RESOURCE_ADDRESS_VERSION,
      hostId: LOCAL_EXECUTION_HOST_ID,
      provider: locator.provider,
      projectKey,
      type: locator.type,
      keyspace: offered.keyspace,
      key: locator.key,
      schema
    },
    expiresAt: Date.now() + LIVE_RESOURCE_READ_TTL_MS
  }
  const changedSchema = since !== undefined && request.since === null
  return liveResourceOpenResult.parse({
    status: 'open',
    frame: {
      ...envelope,
      ...reading.frame,
      ...(changedSchema ? { reset: 'schema_changed' } : {})
    }
  })
}
