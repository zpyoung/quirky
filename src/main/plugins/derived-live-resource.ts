import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  LIVE_RESOURCE_CONTRACT,
  readDerivation,
  resourceViewState,
  type ResourceCondition,
  type ResourceDerivationRequest,
  type ResourceRecord,
  type ResourceSourceView,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'
import type { LiveResourceOpenResult } from '../../shared/plugins/live-resources'
import {
  grantedSources,
  unavailable,
  type LiveResourceGrant,
  type LiveResourcePorts,
  type LiveResourceSourceGrant
} from './live-resource-grants'
import { askProvider, refuseProvider } from './live-resource-provider-call'

/** A source that ends sooner counts as gone, so the derived view never ends together with it. */
export const SOURCE_EXPIRY_MARGIN_MS = 10_000

/** What reading one granted source came to. */
export type SourceAnswer = ResourceView | 'missing' | 'unavailable'

type ReadSource = LiveResourceSourceGrant & {
  view: ResourceView | null
  request: ResourceSourceView
}

function readSource(
  source: LiveResourceSourceGrant,
  answer: SourceAnswer | undefined,
  now: number
): ReadSource {
  if (source.state !== 'granted') {
    return { ...source, view: null, request: { state: source.state } }
  }
  if (typeof answer !== 'object' || answer.expiresAt <= now + SOURCE_EXPIRY_MARGIN_MS) {
    const state = answer === 'missing' ? answer : 'unavailable'
    return { ...source, view: null, request: { state } }
  }
  const { cursor, freshness, coverage, records } = answer
  return {
    ...source,
    view: answer,
    request: {
      state: resourceViewState(answer, now) === 'current' ? 'current' : 'stale',
      schema: cursor.schema,
      revision: cursor.revision,
      freshness,
      coverage,
      records: [...records].map(([id, value]) => ({ id, value }))
    }
  }
}

function conditionOf(sources: readonly ReadSource[], missing: string[]): ResourceCondition {
  const views = sources.flatMap(({ view }) => view ?? [])
  const staleTimes = views.flatMap(({ freshness }) => freshness.staleAt ?? [])
  const unread = sources.filter(({ view }) => !view)
  const isWhole = sources.every(
    ({ view, request }) => request.state === 'current' && view?.coverage.state === 'complete'
  )
  const isUnwell = sources.some(
    ({ view, request }) =>
      request.state === 'unavailable' ||
      request.state === 'stale' ||
      (view !== null && view.health.state !== 'healthy')
  )
  const allMissing = [...new Set([...missing, ...unread.flatMap(({ fields }) => fields)])]
  return {
    freshness: {
      observedAt: Math.min(...views.map(({ freshness }) => freshness.observedAt)),
      staleAt: staleTimes.length > 0 ? Math.min(...staleTimes) : null
    },
    coverage: {
      state: isWhole && allMissing.length === 0 ? 'complete' : 'partial',
      missing: allMissing
    },
    health: isUnwell
      ? { state: 'degraded', reason: 'source_not_current' }
      : { state: 'healthy', reason: null }
  }
}

function changesSince(held: ResourceView, records: readonly ResourceRecord[]) {
  const kept = new Set(records.map(({ id }) => id))
  return {
    changed: records.filter(({ id, value }) => !isDeepStrictEqual(held.records.get(id), value)),
    removed: [...held.records.keys()].filter((id) => !kept.has(id))
  }
}

/**
 * Has the provider combine what the reader may read of each source. The host keeps the cursor, the
 * condition and the reasons for gaps, so a provider can't call a partial result complete.
 */
export async function deriveLiveResource(
  grant: LiveResourceGrant,
  answers: ReadonlyMap<string, SourceAnswer>,
  held: ResourceView | null,
  ports: LiveResourcePorts,
  checkCaller?: () => void
): Promise<LiveResourceOpenResult> {
  const { address, fields } = grant
  const now = Date.now()
  const sources = (grant.sources ?? []).map((source) =>
    readSource(source, answers.get(source.id), now)
  )
  const views = sources.flatMap(({ view }) => view ?? [])
  if (views.length === 0) {
    const isMissing = grantedSources(grant).every(({ id }) => answers.get(id) === 'missing')
    return isMissing ? unavailable('missing') : refuseProvider(grant, 'no_source')
  }

  const { type, key, schema } = address
  const request: ResourceDerivationRequest = {
    type,
    key,
    schema,
    sources: Object.fromEntries(sources.map(({ id, request: view }) => [id, view]))
  }
  const asked = await askProvider(grant, request, ports, checkCaller)
  if (!('answer' in asked)) {
    return asked
  }
  const reading = readDerivation(asked.answer, { fields })
  if (!reading.ok) {
    return refuseProvider(grant, reading.reason)
  }
  const { records, missing } = reading.derivation
  const envelope = {
    contract: LIVE_RESOURCE_CONTRACT,
    address,
    expiresAt: Math.min(...views.map(({ expiresAt }) => expiresAt)),
    ...conditionOf(sources, missing)
  } as const
  if (!held) {
    const cursor = { schema, epoch: randomUUID(), revision: 0 }
    return {
      status: 'open',
      frame: { ...envelope, kind: 'snapshot', reset: null, cursor, records }
    }
  }
  const { changed, removed } = changesSince(held, records)
  const base = held.cursor.revision
  const revision = changed.length + removed.length > 0 ? base + 1 : base
  const cursor = { ...held.cursor, revision }
  return {
    status: 'open',
    frame: { ...envelope, kind: 'change', base, cursor, changed, removed }
  }
}
