import type { ResourceCursor } from '../../packages/plugin-sdk/live-resources'
import type { LiveResourceOpenParams } from '../../shared/plugins/live-resources'
import type { EligibleResources, ResourceCatalogEntry } from '../../shared/plugins/resource-catalog'
import {
  authorizeLiveResource,
  isScopeDenied,
  pluginsBehind,
  visibleParts,
  type LiveResourceAudience,
  type LiveResourceGrant,
  type LiveResourcePorts
} from './live-resource-grants'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { selectedFields } from './resource-field-selection'

type CatalogText = NonNullable<
  NonNullable<ValidDiscoveredPlugin['manifest']['contributes']['liveResources']>[number]['catalog']
>

/** One line of a catalog: a type to read by key, or a single resource that the caller chose. */
export type ResourceOffer = {
  handle: string
  grant: LiveResourceGrant
  text: CatalogText
  /** Null for a type. */
  chosen: {
    key: string
    at: ResourceCursor | null
    selection: string[] | null
    policy: 'required' | 'on-demand' | 'reference' | 'evidence' | 'human-only' | null
  } | null
  fields: string[]
}

export type CatalogView = {
  reader: ValidDiscoveredPlugin
  projectKey: string
  audience: LiveResourceAudience
  eligible: EligibleResources
  ports: LiveResourcePorts
  /** Signs what a handle stands for, for this caller only. */
  sign: (parts: unknown[]) => string
}

/** Stands in for the key while only the type is being authorized. */
const ANY_KEY = 'any'

/** Null for anything that may not be read. Why is nobody's business here. */
export function permittedResource(
  { reader, projectKey, audience, ports }: Omit<CatalogView, 'eligible' | 'sign'>,
  resource: LiveResourceOpenParams['resource'],
  schema?: number
): LiveResourceGrant | null {
  try {
    const only = schema === undefined ? undefined : [schema]
    const access = authorizeLiveResource(reader, { projectKey, resource }, ports, audience, only)
    return access.status === 'granted' ? access.grant : null
  } catch (error) {
    const isUnreadable = error instanceof Error && error.message === 'invalid_resource_address'
    if (isScopeDenied(error) || isUnreadable) {
      return null
    }
    throw error
  }
}

function offerOf(
  { sign }: CatalogView,
  grant: LiveResourceGrant | null,
  chosen: ResourceOffer['chosen']
): ResourceOffer[] {
  const { type } = grant?.address ?? {}
  const declared = grant?.provider.manifest.contributes.liveResources?.find(
    (resource) => resource.type === type
  )
  const text = declared?.catalog
  if (!grant || !text || (chosen && text.key.only && !text.key.only.includes(chosen.key))) {
    return []
  }
  // The host numbers each derived view for itself, so there is no revision to hold one to.
  if (chosen?.at && grant.sources) {
    return []
  }
  const fields = chosen?.selection ? selectedFields(grant.fields, chosen.selection) : grant.fields
  if (fields.length === 0) {
    return []
  }
  const behind = pluginsBehind(grant).map(({ pluginKey, generation, consentFingerprint }) => [
    pluginKey,
    generation,
    consentFingerprint
  ])
  const handle = `res_${sign([behind, visibleParts(grant), chosen])}`
  return [{ handle, grant, text, chosen, fields }]
}

/**
 * Everything the caller may read right now. The caller's own choice, its grants and the declared
 * fields are all applied here, so nothing after this can count, rank or name what is left out.
 */
export function resourceOffers(view: CatalogView): ResourceOffer[] {
  const { reader, eligible } = view
  if (!eligible) {
    const reads = reader.manifest.contributes.liveResourceReads ?? []
    return reads.flatMap(({ pluginKey: provider, type }) =>
      offerOf(view, permittedResource(view, { provider, type, key: ANY_KEY }), null)
    )
  }
  const offers = eligible.flatMap(({ resource, fields, at, policy }) => {
    // A narrower denial wins before anything is counted, ranked or named.
    if (policy === 'human-only') {
      return []
    }
    // Required and evidence pass only an approved frozen revision.
    if ((policy === 'required' || policy === 'evidence') && !at) {
      return []
    }
    const grant = permittedResource(view, resource, at?.schema)
    const chosen = {
      key: grant?.address.key ?? '',
      at: at ?? null,
      selection: fields ?? null,
      policy: policy ?? null
    }
    return offerOf(view, grant, chosen)
  })
  return [...new Map(offers.map((offer) => [offer.handle, offer])).values()]
}

export function entryOf({
  handle,
  grant,
  text,
  chosen
}: Pick<ResourceOffer, 'handle' | 'grant' | 'text' | 'chosen'>): ResourceCatalogEntry {
  const { provider, type, schema } = grant.address
  return {
    handle,
    provider,
    type,
    schema,
    ...(chosen ? { key: chosen.key } : {}),
    description: text.description,
    freshness: chosen?.at ? 'frozen' : 'current'
  }
}

export function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/** Best match first. Every term has to match something that the caller may see anyway. */
export function searchOffers(offers: readonly ResourceOffer[], terms: string[]): ResourceOffer[] {
  const rankOf = ({ grant, text, chosen, fields }: ResourceOffer): number => {
    const { type, provider } = grant.address
    const places: [string, number][] = [
      [type, 4],
      [chosen?.key ?? '', 3],
      [provider, 2],
      [`${text.description}\n${fields.join('\n')}`, 1]
    ]
    const ranks = terms.map(
      (term) => places.find(([content]) => content.toLowerCase().includes(term))?.[1] ?? 0
    )
    return ranks.includes(0) ? 0 : ranks.reduce((sum, rank) => sum + rank, 1)
  }
  return offers
    .map((offer) => ({ offer, rank: rankOf(offer) }))
    .filter(({ rank }) => rank > 0)
    .toSorted((a, b) => b.rank - a.rank)
    .map(({ offer }) => offer)
}
