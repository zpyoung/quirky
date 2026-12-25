import {
  LIVE_RESOURCE_CONTRACT,
  RESOURCE_ADDRESS_VERSION,
  readProviderFrame,
  readResourceAddress,
  resolveResourceVersion,
  type LiveResourceRead,
  type ResourceAddress,
  type ResourceCursor,
  type ResourceLocator,
  type ResourceProviderRequest
} from '../../packages/plugin-sdk/live-resources'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  liveResourceOpenParams,
  type LiveResourceOpenParams,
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

export type LiveResourceUnavailable = Extract<LiveResourceOpenResult, { status: 'unavailable' }>

function unavailable(reason: LiveResourceUnavailable['reason']): LiveResourceUnavailable {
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
  resource: LiveResourceOpenParams['resource']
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

/** The owner's other devices get only versions that are marked `paired` and that they can show. */
export type LiveResourceAudience = 'host' | { pairedSchemas: readonly number[] }

/** One reader's current right to one resource, with the version and fields it may see. */
export type LiveResourceGrant = {
  reader: ValidDiscoveredPlugin
  provider: ValidDiscoveredPlugin
  address: ResourceAddress
  handler: string
  fields: string[]
}

/** Finds the provider and checks both plugins' approval, declarations and project grants. */
export function authorizeLiveResource(
  reader: ValidDiscoveredPlugin,
  { projectKey, resource }: Pick<LiveResourceOpenParams, 'projectKey' | 'resource'>,
  { find, approved, ensure, projectGrants }: LiveResourcePorts,
  audience: LiveResourceAudience = 'host'
): { status: 'granted'; grant: LiveResourceGrant } | LiveResourceUnavailable {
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
  const versions = offered.versions.filter(
    ({ schema, paired }) =>
      audience === 'host' || (paired && audience.pairedSchemas.includes(schema))
  )
  const version = resolveResourceVersion(
    saved,
    { ...offered, versions },
    {
      contracts: [reader.manifest.requires?.liveResources ?? 0],
      schemas
    }
  )
  if (!version.ok) {
    return unavailable(version.reason)
  }
  return {
    status: 'granted',
    grant: {
      reader,
      provider,
      handler: offered.handler,
      fields: version.fields,
      address: {
        version: RESOURCE_ADDRESS_VERSION,
        hostId: LOCAL_EXECUTION_HOST_ID,
        provider: locator.provider,
        projectKey,
        type: locator.type,
        keyspace: offered.keyspace,
        key: locator.key,
        schema: version.schema
      }
    }
  }
}

/** Why a paired reader has no version. Call it only after its other access was granted. */
export function offersPairedVersion(
  reader: ValidDiscoveredPlugin,
  resource: LiveResourceOpenParams['resource'],
  { find }: LiveResourcePorts
): boolean {
  const target = readTarget(resource)
  if (!target) {
    return true
  }
  const { pluginKey, type } = declaredRead(reader, target.locator)
  const offered = find(pluginKey)?.manifest.contributes.liveResources
  return Boolean(
    offered?.some((entry) => entry.type === type && entry.versions.some(({ paired }) => paired))
  )
}

/** Throws `scope_denied` without the project, and `stale_generation` once either plugin changed. */
export function checkLiveResourceGrant(
  { reader, provider, address: { projectKey } }: LiveResourceGrant,
  { find, approved, projectGrants }: LiveResourcePorts
): void {
  const plugins = [reader, provider]
  if (!plugins.every((plugin) => holdsProjectGrant(plugin, projectKey, projectGrants))) {
    throw new Error('scope_denied')
  }
  requireUnchangedPlugins(plugins, projectKey, find, approved)
}

export function isScopeDenied(error: unknown): boolean {
  return error instanceof Error && error.message === 'scope_denied'
}

/** Logged without the provider's message, which could quote records the reader may not see. */
export function refuseProvider(
  { address }: LiveResourceGrant,
  reason: string
): LiveResourceUnavailable {
  console.warn(
    `[plugin-live-resources] ${address.provider} could not serve ${address.type}: ${reason}`
  )
  return unavailable('provider_failed')
}

/** Asks the provider once. The grant is checked again before and after its handler runs. */
export async function readLiveResource(
  grant: LiveResourceGrant,
  since: ResourceCursor | null,
  ports: LiveResourcePorts,
  checkCaller: () => void = () => {}
): Promise<LiveResourceOpenResult> {
  const { reader, provider, address, handler, fields } = grant
  const { projectKey, type, key, schema } = address
  const check = () => {
    checkCaller()
    checkLiveResourceGrant(grant, ports)
  }
  if (!ports.ensure) {
    throw new Error('scope_denied')
  }
  const request: ResourceProviderRequest = { type, key, schema, since }
  let answer: unknown
  try {
    const worker = await ports.ensure(provider)
    check()
    answer = await worker.invokeCommand(handler, request, {
      kind: 'plugin',
      subject: reader.pluginKey,
      projectKeys: [projectKey]
    })
  } catch {
    check()
    return refuseProvider(grant, 'handler_failed')
  }
  check()

  const reading = readProviderFrame(answer, { schema, fields, since })
  if (!reading.ok) {
    return refuseProvider(grant, reading.reason)
  }
  if (reading.frame.kind === 'missing') {
    return unavailable('missing')
  }
  return {
    status: 'open',
    frame: {
      contract: LIVE_RESOURCE_CONTRACT,
      address,
      expiresAt: Date.now() + LIVE_RESOURCE_READ_TTL_MS,
      ...reading.frame
    }
  }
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
  const { since, ...target } = liveResourceOpenParams.parse(input)
  checkCaller()
  const access = authorizeLiveResource(reader, target, ports)
  if (access.status !== 'granted') {
    return access
  }
  // A cursor counts changes to one schema version's records, so it can't cross over.
  const continues = since?.schema === access.grant.address.schema
  const result = await readLiveResource(access.grant, continues ? since : null, ports, checkCaller)
  return since && !continues && result.status === 'open' && result.frame.kind === 'snapshot'
    ? { status: 'open', frame: { ...result.frame, reset: 'schema_changed' } }
    : result
}
