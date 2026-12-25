import {
  applyResourceFrame,
  LIVE_RESOURCE_CONTRACT,
  readProviderFrame,
  type ResourceCursor
} from '../../packages/plugin-sdk/live-resources'
import {
  liveResourceOpenParams,
  type LiveResourceOpenResult
} from '../../shared/plugins/live-resources'
import { deriveLiveResource, type SourceAnswer } from './derived-live-resource'
import {
  authorizeLiveResource,
  grantedSources,
  unavailable,
  type LiveResourceAudience,
  type LiveResourceGrant,
  type LiveResourcePorts
} from './live-resource-grants'
import { askProvider, refuseProvider } from './live-resource-provider-call'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

/** How long a reader may show an answer before it has to prove its access again. */
export const LIVE_RESOURCE_READ_TTL_MS = 5 * 60_000
/** One read of a derived resource goes on without a source that takes longer. */
export const SOURCE_READ_LIMIT_MS = 10_000

/** Asks the provider once for a resource that reads its own data. */
export async function readLiveResource(
  grant: LiveResourceGrant,
  since: ResourceCursor | null,
  ports: LiveResourcePorts,
  checkCaller?: () => void
): Promise<LiveResourceOpenResult> {
  const { address, fields } = grant
  const { type, key, schema } = address
  const asked = await askProvider(grant, { type, key, schema, since }, ports, checkCaller)
  if (!('answer' in asked)) {
    return asked
  }
  const reading = readProviderFrame(asked.answer, { schema, fields, since })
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

async function readSourceOnce(
  grant: LiveResourceGrant,
  ports: LiveResourcePorts,
  checkCaller: () => void
): Promise<SourceAnswer> {
  const { address } = grant
  try {
    const result = await readLiveResource(grant, null, ports, checkCaller)
    if (result.status === 'open') {
      const first = applyResourceFrame(null, result.frame, {
        resource: address,
        schemas: [address.schema]
      })
      return first.status === 'updated' ? first.view : 'unavailable'
    }
    return result.reason === 'missing' ? 'missing' : 'unavailable'
  } catch {
    // Lost access shows up again in the check before the derivation, which ends the whole read.
    return 'unavailable'
  }
}

async function readDerivedOnce(
  grant: LiveResourceGrant,
  ports: LiveResourcePorts,
  checkCaller: () => void
): Promise<LiveResourceOpenResult> {
  const limit = Promise.withResolvers<'unavailable'>()
  const timer = setTimeout(() => limit.resolve('unavailable'), SOURCE_READ_LIMIT_MS)
  try {
    const answers = await Promise.all(
      grantedSources(grant).map(async ({ id, grant: source }) => {
        const answer = await Promise.race([
          readSourceOnce(source, ports, checkCaller),
          limit.promise
        ])
        return [id, answer] as const
      })
    )
    return await deriveLiveResource(grant, new Map(answers), null, ports, checkCaller)
  } finally {
    clearTimeout(timer)
  }
}

/** Reads a resource that was just authorized, from its own data or from its sources. */
export function readGrantedResource(
  grant: LiveResourceGrant,
  since: ResourceCursor | null,
  ports: LiveResourcePorts,
  checkCaller: () => void
): Promise<LiveResourceOpenResult> {
  return grant.sources
    ? readDerivedOnce(grant, ports, checkCaller)
    : readLiveResource(grant, since, ports, checkCaller)
}

/**
 * Reads one resource from the plugin that owns it. Both grants are checked again on every call,
 * before and after the provider runs, so a saved address or a cursor never stands in for access.
 */
export async function openLiveResource(
  reader: ValidDiscoveredPlugin,
  input: unknown,
  ports: LiveResourcePorts,
  checkCaller: () => void,
  audience: LiveResourceAudience = 'host'
): Promise<LiveResourceOpenResult> {
  const { since, ...target } = liveResourceOpenParams.parse(input)
  checkCaller()
  const access = authorizeLiveResource(reader, target, ports, audience)
  if (access.status !== 'granted') {
    return access
  }
  const { grant } = access
  // A cursor counts changes to one schema version's records, so it can't cross over.
  const isSameSchema = since?.schema === grant.address.schema
  const result = await readGrantedResource(grant, isSameSchema ? since : null, ports, checkCaller)
  // One read keeps no earlier view of a derived resource to count changes from.
  const startsOver = since && (!isSameSchema || grant.sources)
  if (!startsOver || result.status !== 'open' || result.frame.kind !== 'snapshot') {
    return result
  }
  const reset = isSameSchema ? 'epoch_changed' : 'schema_changed'
  return { status: 'open', frame: { ...result.frame, reset } }
}
