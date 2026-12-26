import { createHmac, randomBytes } from 'node:crypto'
import {
  applyResourceFrame,
  resourceViewState,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'
import type { LiveResourceOpenResult } from '../../shared/plugins/live-resources'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import {
  RESOURCE_CATALOG_BYTES,
  resourceCatalogDescribeParams,
  resourceCatalogListParams,
  resourceCatalogReadParams,
  type EligibleResources,
  type ResourceCatalogDescribeResult,
  type ResourceCatalogListParams,
  type ResourceCatalogListResult,
  type ResourceCatalogReadParams,
  type ResourceCatalogReadResult,
  type ResourceCatalogRefusal
} from '../../shared/plugins/resource-catalog'
import { WORKFLOW_KEY_PATTERN } from '../../shared/plugins/workflow-key'
import type { LiveResourceGrant, LiveResourcePorts } from './live-resource-grants'
import { redactFrame } from './paired-resource-redaction'
import type { PluginAuditLog } from './plugin-audit-log'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { LIVE_RESOURCE_READ_TTL_MS, readGrantedResource } from './plugin-live-resources'
import { holdsProjectGrant } from './plugin-project-scopes'
import { itemsWithin, jsonBytes } from './resource-answer-budget'
import { ResourceCatalogAttempts } from './resource-catalog-attempts'
import {
  entryOf,
  permittedResource,
  queryTerms,
  resourceOffers,
  searchOffers,
  type CatalogView,
  type ResourceOffer
} from './resource-catalog-offers'
import { selectedFields, selectRecordFields, touchesSelection } from './resource-field-selection'

export type CatalogAudit = Pick<PluginAuditLog, 'record'>
type Call = { check: () => void; caller?: PluginInvocation }
type Served<Answer> = { answer: Answer; offer?: ResourceOffer }

/** The callers a person or their agent stands behind. A job or another plugin has neither. */
export const CATALOG_CALLERS: readonly PluginInvocation['kind'][] = [
  'desktop',
  'local-cli',
  'paired-device',
  'avatar',
  'bot'
]
/** Room for what surrounds the entries or records of an answer. */
const LIST_FRAME_BYTES = 256
const DESCRIPTION_FRAME_BYTES = 64
const READ_FRAME_BYTES = 512

function refusal(
  reason: ResourceCatalogRefusal['reason'],
  retryAfterMs?: number
): ResourceCatalogRefusal {
  return { status: 'unavailable', reason, ...(retryAfterMs ? { retryAfterMs } : {}) }
}

/**
 * Lets the agent behind a plugin's tools find and read live resources. It works only with what that
 * plugin declared to read, in the one project of the running command. A handle names an offer and
 * carries no access: the offer has to come out the same again on every call.
 */
export class PluginResourceCatalog {
  /** New for each run of the host, so no handle outlives it. */
  private readonly signingKey = randomBytes(32)
  private readonly attempts = new ResourceCatalogAttempts()

  constructor(
    private readonly ports: LiveResourcePorts,
    private readonly audit?: CatalogAudit
  ) {}

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: string,
    input: unknown,
    call: Call
  ): Promise<unknown> {
    switch (method) {
      case 'resourceCatalog.list': {
        const params = resourceCatalogListParams.parse(input)
        return this.serve(plugin, method, params, call, async (view) => ({
          answer: this.list(view, params)
        }))
      }
      case 'resourceCatalog.describe': {
        const params = resourceCatalogDescribeParams.parse(input)
        return this.serve(plugin, method, params, call, async (view) =>
          this.describe(this.held(view, params.handle))
        )
      }
      case 'resourceCatalog.read': {
        const params = resourceCatalogReadParams.parse(input)
        return this.serve(plugin, method, params, call, async (view) => {
          const offer = this.held(view, params.handle)
          return offer
            ? { offer, answer: await this.read(view, offer, params, call) }
            : { answer: refusal('stale_handle') }
        })
      }
      default:
        throw new Error('unsupported_contract')
    }
  }

  private async serve<Answer extends { status: string }>(
    reader: ValidDiscoveredPlugin,
    method: string,
    { projectKey, eligible }: { projectKey: string; eligible?: EligibleResources },
    { check, caller }: Call,
    answerFor: (view: CatalogView) => Promise<Served<Answer | ResourceCatalogRefusal>>
  ): Promise<Answer | ResourceCatalogRefusal> {
    check()
    if (
      !caller ||
      !CATALOG_CALLERS.includes(caller.kind) ||
      !caller.projectKeys.includes(projectKey)
    ) {
      throw new Error('scope_denied')
    }
    const principal = JSON.stringify([
      reader.pluginKey,
      caller.kind,
      caller.subject,
      caller.source?.session
    ])
    const record = (outcome: 'ok' | 'error', parts: string[]) =>
      this.record(reader, method, caller, outcome, parts)
    const wait = this.attempts.admit(principal)
    if (wait) {
      if (wait.isFirst) {
        record('error', ['reason=rate_limited'])
      }
      return refusal('rate_limited', wait.retryAfterMs)
    }
    try {
      if (
        reader.manifest.requires?.resourceCatalog !== 1 ||
        !this.ports.approved(reader) ||
        !holdsProjectGrant(reader, projectKey, this.ports.projectGrants)
      ) {
        throw new Error('scope_denied')
      }
      const schemas = reader.manifest.contributes.liveResourceReads?.flatMap((read) => read.schemas)
      const { answer, offer } = await answerFor({
        reader,
        projectKey,
        eligible,
        ports: this.ports,
        audience: caller.kind === 'paired-device' ? { pairedSchemas: schemas ?? [] } : 'host',
        sign: (parts) => this.sign([principal, projectKey, ...parts])
      })
      check()
      const { provider, type } = offer?.grant.address ?? {}
      const reason = 'reason' in answer ? answer.reason : null
      if (reason) {
        this.attempts.refuse(principal)
      }
      record(reason ? 'error' : 'ok', [
        ...(provider ? [`resource=${provider}/${type}`] : []),
        ...(reason ? [`reason=${reason}`] : []),
        `bytes=${jsonBytes(answer)}`
      ])
      return answer
    } catch (error) {
      this.attempts.refuse(principal)
      record('error', ['reason=denied'])
      throw error
    }
  }

  private sign(parts: unknown[]): string {
    const digest = createHmac('sha256', this.signingKey).update(JSON.stringify(parts))
    return digest.digest('base64url').slice(0, 22)
  }

  /** The same answer for a handle that went stale, belongs to someone else or never existed. */
  private held(view: CatalogView, handle: string): ResourceOffer | undefined {
    return resourceOffers(view).find((offer) => offer.handle === handle)
  }

  private list(
    view: CatalogView,
    { query, cursor, limit, maxBytes }: ResourceCatalogListParams
  ): ResourceCatalogListResult {
    const terms = queryTerms(query)
    const found = searchOffers(resourceOffers(view), terms)
    const handles = found.map(({ handle }) => handle)
    // A page belongs to the exact list that it continues.
    const cursorAt = (offset: number) => `${offset}.${view.sign(['page', offset, terms, handles])}`
    const start = cursor === undefined ? 0 : Number.parseInt(cursor, 10)
    if (cursor !== undefined && cursor !== cursorAt(start)) {
      return refusal('stale_cursor')
    }
    const entries = itemsWithin(
      found.slice(start, start + limit).map(entryOf),
      maxBytes - LIST_FRAME_BYTES
    )
    const end = start + entries.length
    return {
      status: 'listed',
      entries,
      total: found.length,
      next: end < found.length ? cursorAt(end) : null
    }
  }

  private describe(offer: ResourceOffer | undefined): Served<ResourceCatalogDescribeResult> {
    if (!offer) {
      return { answer: refusal('stale_handle') }
    }
    const { text, chosen, fields } = offer
    const { description, only } = text.key
    const key = {
      type: 'string' as const,
      description,
      ...(only ? { enum: only } : { pattern: WORKFLOW_KEY_PATTERN.source })
    }
    const described = {
      status: 'described' as const,
      ...entryOf(offer),
      parameters: {
        type: 'object' as const,
        properties: chosen ? {} : { key },
        required: chosen ? [] : ['key' as const],
        additionalProperties: false as const
      },
      validForMs: LIVE_RESOURCE_READ_TTL_MS,
      revision: chosen?.at ?? null
    }
    const room = RESOURCE_CATALOG_BYTES.describe - jsonBytes(described) - DESCRIPTION_FRAME_BYTES
    const shown = itemsWithin(fields, room)
    return {
      offer,
      answer: { ...described, fields: shown, moreFields: fields.length - shown.length }
    }
  }

  private async read(
    view: CatalogView,
    offer: ResourceOffer,
    params: ResourceCatalogReadParams,
    call: Call
  ): Promise<ResourceCatalogReadResult> {
    // Reference permits discovery and provenance, never delivery of the record itself.
    if (offer.chosen?.policy === 'reference') {
      return refusal('policy_denied')
    }
    const { chosen, text } = offer
    const key = chosen?.key ?? params.key
    const isOtherKey = chosen && params.key !== undefined && params.key !== chosen.key
    if (!key || isOtherKey || (text.key.only && !text.key.only.includes(key))) {
      return refusal('invalid_key')
    }
    const isPermitted = (path: string) => selectedFields(offer.fields, [path]).length > 0
    if (params.fields && !params.fields.every(isPermitted)) {
      return refusal('unknown_field')
    }
    const { provider, type } = offer.grant.address
    const grant = chosen ? offer.grant : permittedResource(view, { provider, type, key })
    const result = grant && (await this.open(grant, call))
    if (!result) {
      return refusal('stale_handle')
    }
    if (result.status !== 'open') {
      return refusal(result.reason)
    }
    const { address } = result.frame
    const frame = view.audience === 'host' ? result.frame : redactFrame(result.frame)
    const reading = applyResourceFrame(null, frame, {
      resource: address,
      schemas: [address.schema]
    })
    if (reading.status !== 'updated') {
      return refusal('provider_failed')
    }
    const at = chosen?.at
    const { cursor } = reading.view
    if (at && (at.epoch !== cursor.epoch || at.revision !== cursor.revision)) {
      return refusal('revision_changed')
    }
    return pageOf(offer, reading.view, params)
  }

  /** Null once a plugin or grant changed under the read, which makes its handle stale. */
  private async open(
    grant: LiveResourceGrant,
    { check }: Call
  ): Promise<LiveResourceOpenResult | null> {
    try {
      return await readGrantedResource(grant, null, this.ports, check)
    } catch (error) {
      check()
      if (error instanceof Error && ['scope_denied', 'stale_generation'].includes(error.message)) {
        return null
      }
      throw error
    }
  }

  /** Holds no query, key, project or content. A read never waits for the log or fails with it. */
  private record(
    { pluginKey }: ValidDiscoveredPlugin,
    method: string,
    { kind, source }: PluginInvocation,
    outcome: 'ok' | 'error',
    parts: string[]
  ): void {
    const session = source ? [`session=${source.session.slice(0, 12)}`] : []
    const summary = [`caller=${kind}`, ...session, ...parts].join(' ')
    this.audit
      ?.record({ ts: Date.now(), actor: `plugin:${pluginKey}`, method, summary, outcome })
      .catch(() => {
        console.warn('[plugin-resource-catalog] could not write the audit log')
      })
  }
}

/** The part of a view that was asked for, may be shown and fits, with what was left out. */
function pageOf(
  { handle, chosen, fields: permitted }: ResourceOffer,
  view: ResourceView,
  { fields: asked, from, maxBytes }: ResourceCatalogReadParams
): ResourceCatalogReadResult {
  const fields = asked ? selectedFields(permitted, asked) : permitted
  const selections = [chosen?.selection, asked].filter((selection) => !!selection)
  const records = [...view.records].flatMap(([id, value]) => {
    const kept = selectRecordFields(value, fields)
    return kept ? [{ id, value: kept }] : []
  })
  const start = from === undefined ? 0 : records.findIndex(({ id }) => id === from)
  if (start === -1) {
    return refusal('unknown_record')
  }
  const { address, cursor, freshness, coverage, health, expiresAt } = view
  const { provider, type, schema, key } = address
  const missing = coverage.missing.filter((path) =>
    selections.every((selection) => touchesSelection(path, selection))
  )
  const named = itemsWithin(missing, maxBytes / 8)
  const answer = {
    status: 'read' as const,
    handle,
    provider,
    type,
    schema,
    key,
    revision: cursor,
    state: resourceViewState(view, Date.now()) === 'current' ? ('current' as const) : 'stale',
    freshness,
    coverage: { state: coverage.state, missing: named },
    moreMissing: missing.length - named.length,
    health,
    expiresAt
  } satisfies Partial<ResourceCatalogReadResult>
  const rest = records.slice(start)
  const page = itemsWithin(rest, maxBytes - jsonBytes(answer) - READ_FRAME_BYTES)
  const [first] = rest
  const oversized = page.length === 0 && first ? { id: first.id, bytes: jsonBytes(first) } : null
  const remaining = rest.slice(page.length + (oversized ? 1 : 0))
  return {
    ...answer,
    records: page,
    oversized,
    next: remaining[0]?.id ?? null,
    remaining: remaining.length
  }
}
