import {
  RESOURCE_ADDRESS_VERSION,
  readResourceAddress,
  resourceIdentity,
  resolveResourceVersion,
  type LiveResourceDeclaration,
  type LiveResourceRead,
  type LiveResourceSource,
  type ResourceAddress,
  type ResourceLocator
} from '../../packages/plugin-sdk/live-resources'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { coversField } from '../../shared/plugins/live-resource-manifest'
import type {
  LiveResourceOpenParams,
  LiveResourceOpenResult
} from '../../shared/plugins/live-resources'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { holdsProjectGrant, type ProjectGrantsSource } from './plugin-project-scopes'
import { requireUnchangedPlugins } from './plugin-requests'
import type { PluginWorkerController } from './plugin-worker-controller'

export type LiveResourcePorts = {
  find: (key: string) => ValidDiscoveredPlugin | undefined
  approved: (plugin: ValidDiscoveredPlugin) => boolean
  ensure?: PluginWorkerController['ensure']
  projectGrants?: ProjectGrantsSource
}

export type LiveResourceUnavailable = Extract<LiveResourceOpenResult, { status: 'unavailable' }>

export function unavailable(reason: LiveResourceUnavailable['reason']): LiveResourceUnavailable {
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

type ReadTarget = Pick<LiveResourceOpenParams, 'projectKey' | 'resource'>

/** One reader's current right to one resource, with the version and fields it may see. */
export type LiveResourceGrant = {
  reader: ValidDiscoveredPlugin
  provider: ValidDiscoveredPlugin
  address: ResourceAddress
  handler: string
  fields: string[]
  /** What a derived resource reads for this reader. Null for one that reads its own data. */
  sources: LiveResourceSourceGrant[] | null
}

export type LiveResourceSourceGrant = Pick<LiveResourceSource, 'id' | 'fields'> &
  (
    | {
        state: 'granted'
        grant: LiveResourceGrant
        schemas: number[]
        /** The deriving plugin's own right to another plugin's resource. */
        derivedBy: LiveResourceGrant | null
      }
    /** Either plugin lacks the right, whether or not there is anything to read. */
    | { state: 'withheld' }
    | { state: 'unavailable' }
  )
export type GrantedLiveResourceSource = Extract<LiveResourceSourceGrant, { state: 'granted' }>

export function grantedSources({ sources }: LiveResourceGrant): GrantedLiveResourceSource[] {
  return (sources ?? []).filter((source) => source.state === 'granted')
}

/** Finds the provider and checks both plugins' approval, declarations and project grants. */
export function authorizeLiveResource(
  reader: ValidDiscoveredPlugin,
  target: ReadTarget,
  ports: LiveResourcePorts,
  audience: LiveResourceAudience = 'host',
  /** The only versions to consider, when a deriving plugin has to understand them too. */
  onlySchemas?: readonly number[]
): { status: 'granted'; grant: LiveResourceGrant } | LiveResourceUnavailable {
  const access = authorizeResource(reader, target, ports, audience, onlySchemas)
  if (access.status !== 'granted') {
    return access
  }
  const { grant, offered } = access
  if (!offered.sources) {
    return { status: 'granted', grant }
  }
  const sources = offered.sources.map((source) => {
    const fields = source.fields.filter((path) =>
      grant.fields.some((field) => coversField(path, field))
    )
    return authorizeSource({ ...source, fields }, grant, ports, audience)
  })
  if (!sources.some(({ state }) => state === 'granted')) {
    if (sources.every(({ state }) => state === 'withheld')) {
      throw new Error('scope_denied')
    }
    return unavailable('not_enabled')
  }
  const withheld = sources.flatMap((source) => (source.state === 'withheld' ? source.fields : []))
  const fields = grant.fields.filter((field) => !withheld.some((path) => coversField(path, field)))
  return { status: 'granted', grant: { ...grant, fields, sources } }
}

/** The reader needs its own right to a source, so deriving never shows it more than reading does. */
function authorizeSource(
  { id, pluginKey, type, schemas, fields }: LiveResourceSource,
  { reader, provider: deriver, address: { projectKey, key } }: LiveResourceGrant,
  ports: LiveResourcePorts,
  audience: LiveResourceAudience
): LiveResourceSourceGrant {
  const target = { projectKey, resource: { provider: pluginKey, type, key } }
  const authorize = (plugin: ValidDiscoveredPlugin, from: LiveResourceAudience) =>
    authorizeResource(plugin, target, ports, from, schemas)
  try {
    const access = authorize(reader, audience === 'host' ? 'host' : { pairedSchemas: schemas })
    if (access.status !== 'granted') {
      const isKeptHere = audience !== 'host' && access.reason === 'unsupported_version'
      return { id, fields, state: isKeptHere ? 'withheld' : 'unavailable' }
    }
    const own = pluginKey === deriver.pluginKey ? null : authorize(deriver, 'host')
    // A source with sources of its own could lead back here.
    if (access.offered.sources || (own && own.status !== 'granted')) {
      return { id, fields, state: 'unavailable' }
    }
    const derivedBy = own && own.grant
    return { id, fields, state: 'granted', grant: access.grant, schemas, derivedBy }
  } catch {
    return { id, fields, state: 'withheld' }
  }
}

function authorizeResource(
  reader: ValidDiscoveredPlugin,
  { projectKey, resource }: ReadTarget,
  { find, approved, ensure, projectGrants }: LiveResourcePorts,
  audience: LiveResourceAudience,
  onlySchemas?: readonly number[]
):
  | { status: 'granted'; grant: LiveResourceGrant; offered: LiveResourceDeclaration }
  | LiveResourceUnavailable {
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
      (audience === 'host' || (paired && audience.pairedSchemas.includes(schema))) &&
      (!onlySchemas || onlySchemas.includes(schema))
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
    offered,
    grant: {
      reader,
      provider,
      handler: offered.handler,
      fields: version.fields,
      sources: null,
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

/**
 * Throws `scope_denied` without the project, and `stale_generation` once either plugin changed. A
 * lost source is a change too: the resource stays readable without it.
 */
export function checkLiveResourceGrant(grant: LiveResourceGrant, ports: LiveResourcePorts): void {
  const { find, approved, projectGrants } = ports
  const { reader, provider, address } = grant
  const { projectKey } = address
  const plugins = [reader, provider]
  if (!plugins.every((plugin) => holdsProjectGrant(plugin, projectKey, projectGrants))) {
    throw new Error('scope_denied')
  }
  requireUnchangedPlugins(plugins, projectKey, find, approved)
  try {
    for (const { grant: source, derivedBy } of grantedSources(grant)) {
      checkLiveResourceGrant(source, ports)
      if (derivedBy) {
        checkLiveResourceGrant(derivedBy, ports)
      }
    }
  } catch {
    throw new Error('stale_generation')
  }
}

/** Every plugin whose approval, version or project grant decides what this grant shows. */
export function pluginsBehind(grant: LiveResourceGrant): ValidDiscoveredPlugin[] {
  const { reader, provider } = grant
  return [reader, provider, ...grantedSources(grant).map(({ grant: source }) => source.provider)]
}

/** Equal for two grants of one reader only when both show the same data from the same places. */
export function visibleParts({ address, fields, sources }: LiveResourceGrant): unknown[] {
  return [
    resourceIdentity(address),
    address.schema,
    fields,
    sources?.map((source) => [
      source.id,
      source.state,
      source.state === 'granted' ? visibleParts(source.grant) : null
    ])
  ]
}

export function isScopeDenied(error: unknown): boolean {
  return error instanceof Error && error.message === 'scope_denied'
}
