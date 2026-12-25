import { applyResourceFrame, resourceViewState } from '../../packages/plugin-sdk/live-resources'
import type { ResourceAddress, ResourceRecord } from '../../packages/plugin-sdk/live-resources'
import type { ResourceViewSourceReading } from '../../packages/plugin-sdk/resource-views'
import { coversField } from '../../shared/plugins/live-resource-manifest'
import {
  resourceViewUses,
  type ResourceViewDefinition,
  type ResourceViewSource,
  type ResourceViewUse
} from '../../shared/plugins/resource-view-definition'
import {
  authorizeLiveResource,
  isScopeDenied,
  pluginsBehind,
  visibleParts,
  type LiveResourceGrant,
  type LiveResourcePorts
} from './live-resource-grants'
import { redactFrame } from './paired-resource-redaction'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { readGrantedResource } from './plugin-live-resources'
import { selectRecordFields } from './resource-field-selection'

export type ResourceViewContent = {
  definition: ResourceViewDefinition
  /** The host's own name for each source, by source ID. */
  addresses: Readonly<Record<string, ResourceAddress>>
}

export type ResourceViewReaders = {
  projectKey: string
  /** The view shows only what every one of them may read. The last one asks for it. */
  plugins: readonly [ValidDiscoveredPlugin, ...ValidDiscoveredPlugin[]]
  isPaired: boolean
}

export type BoundResourceViewSource = {
  source: ResourceViewSource
  use: ResourceViewUse
  fields: string[]
  withheld: string[]
  grants: LiveResourceGrant[]
  reason: ResourceViewSourceReading['reason']
}

const NO_USE: ResourceViewUse = { fields: [], records: [], prefixes: [] }

function authorize(
  reader: ValidDiscoveredPlugin,
  { schema, ...locator }: ResourceViewSource,
  address: ResourceAddress | undefined,
  { projectKey, isPaired }: ResourceViewReaders,
  ports: LiveResourcePorts
): { grant: LiveResourceGrant } | { reason: NonNullable<ResourceViewSourceReading['reason']> } {
  const { provider, type, key } = locator
  try {
    const access = authorizeLiveResource(
      reader,
      { projectKey, resource: address ?? { provider, type, key } },
      ports,
      isPaired ? { pairedSchemas: [schema] } : 'host',
      [schema]
    )
    return access.status === 'granted' ? { grant: access.grant } : { reason: access.reason }
  } catch (error) {
    if (isScopeDenied(error)) {
      return { reason: 'not_permitted' }
    }
    throw error
  }
}

/** What each source of a view gives these readers right now. Nothing is read yet. */
export function bindResourceView(
  { definition, addresses }: ResourceViewContent,
  readers: ResourceViewReaders,
  ports: LiveResourcePorts
): BoundResourceViewSource[] {
  const uses = resourceViewUses(definition.blocks)
  return definition.sources.map((source) => {
    const use = uses.get(source.id) ?? NO_USE
    const answers = readers.plugins.map((plugin) =>
      authorize(plugin, source, addresses[source.id], readers, ports)
    )
    const refused = answers.find((answer) => 'reason' in answer)
    if (refused && 'reason' in refused) {
      const { reason } = refused
      return { source, use, fields: [], withheld: use.fields, grants: [], reason }
    }
    const grants = answers.flatMap((answer) => ('grant' in answer ? [answer.grant] : []))
    const withheld = use.fields.filter((field) =>
      grants.some((grant) => !grant.fields.some((path) => coversField(path, field)))
    )
    const fields = use.fields.filter((field) => !withheld.includes(field))
    return {
      source,
      use,
      fields,
      withheld,
      grants,
      reason: fields.length === 0 ? 'not_permitted' : null
    }
  })
}

/** Differs once anything changed that decides what the view shows. */
export function resourceViewRights(bound: readonly BoundResourceViewSource[]): unknown[] {
  return bound.map(({ source, fields, withheld, grants, reason }) => [
    source.id,
    fields,
    withheld,
    reason,
    grants.map((grant) => [
      pluginsBehind(grant).map(({ pluginKey, generation, consentFingerprint }) => [
        pluginKey,
        generation,
        consentFingerprint
      ]),
      visibleParts(grant)
    ])
  ])
}

type SourceData = Pick<ResourceViewSourceReading, 'state' | 'reason' | 'observedAt'> & {
  records: readonly ResourceRecord[]
}
const unavailable = (reason: ResourceViewSourceReading['reason']): SourceData => ({
  state: 'unavailable',
  reason,
  observedAt: null,
  records: []
})

async function readSource(
  { grants, reason }: BoundResourceViewSource,
  { isPaired }: ResourceViewReaders,
  ports: LiveResourcePorts,
  check: () => void
): Promise<SourceData> {
  const grant = grants.at(-1)
  if (reason || !grant) {
    return unavailable(reason ?? 'not_permitted')
  }
  try {
    const result = await readGrantedResource(grant, null, ports, check)
    if (result.status !== 'open') {
      return unavailable(result.reason)
    }
    const { address } = grant
    const frame = isPaired ? redactFrame(result.frame) : result.frame
    const read = applyResourceFrame(null, frame, { resource: address, schemas: [address.schema] })
    if (read.status !== 'updated') {
      return unavailable('provider_failed')
    }
    return {
      state: resourceViewState(read.view, Date.now()) === 'current' ? 'current' : 'stale',
      reason: null,
      observedAt: read.view.freshness.observedAt,
      records: [...read.view.records].map(([id, value]) => ({ id, value }))
    }
  } catch (error) {
    check()
    if (error instanceof Error && ['scope_denied', 'stale_generation'].includes(error.message)) {
      return unavailable('not_permitted')
    }
    return unavailable('provider_failed')
  }
}

/**
 * Reads every source at once and keeps only the records and fields that the view uses. The rights
 * are worked out again afterwards, so whatever was withdrawn during the read is left out.
 */
export async function readResourceView(
  content: ResourceViewContent,
  readers: ResourceViewReaders,
  ports: LiveResourcePorts,
  options: { check: () => void; isSample: boolean }
): Promise<{ sources: ResourceViewSourceReading[]; bound: BoundResourceViewSource[] }> {
  const { check, isSample } = options
  const asked = bindResourceView(content, readers, ports)
  const answers = await Promise.all(
    asked.map((source) =>
      isSample ? unavailable(source.reason) : readSource(source, readers, ports, check)
    )
  )
  check()
  const bound = bindResourceView(content, readers, ports)
  const sources = bound.map(({ source, use, fields, withheld, reason }, index) => {
    const data = reason ? unavailable(reason) : (answers[index] ?? unavailable('provider_failed'))
    const isUsed = (id: string) =>
      use.records.includes(id) || use.prefixes.some((prefix) => id.startsWith(prefix))
    return {
      ...source,
      ...data,
      fields,
      withheld,
      records: data.records.flatMap(({ id, value }) => {
        const kept = isUsed(id) ? selectRecordFields(value, fields) : null
        return kept ? [{ id, value: kept }] : []
      })
    }
  })
  return { sources, bound }
}
