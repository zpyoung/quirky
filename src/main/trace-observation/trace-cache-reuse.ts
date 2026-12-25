// Compares what a provider read from its cache with what the request before left there, and names
// the first recorded change in the prompt. A change coincides with a loss; nothing here proves that
// it caused one.

import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryContext,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import {
  CHARACTERS_PER_TOKEN,
  type TraceCacheChange,
  type TraceCacheReading
} from '../../shared/trace-cost'
import type { LedgerRequest } from './trace-request-ledger'
import type { UsageEvent } from './trace-request-prices'

type RequestContext = NonNullable<TrajectoryContext['request']>
type Part = RequestContext['segments'][number]['part']

const PARTS: readonly Part[] = ['tools', 'system', 'pins', 'compaction', 'conversation']
/** What a part is called when only its order, or only its dates and times, changed. */
const LOOSE_CHANGES: Partial<Record<Part, TraceCacheChange>> = {
  tools: 'tool_order',
  system: 'system_time'
}

const contextOf = ({ context }: UsageEvent): RequestContext | null =>
  context && !isTrajectoryUnknown(context) ? (context.request ?? null) : null

const partOf = ({ segments }: RequestContext, part: Part) =>
  segments.find((segment) => segment.part === part)

/** How much of the conversation every request from the first to the last of these had in common. */
function sharedStart(
  requests: readonly RequestContext[]
): { messages: number; characters: number } | null {
  let least = { messages: Infinity, characters: Infinity }
  for (const [at, request] of requests.entries()) {
    const before = requests[at - 1]
    if (!before) {
      continue
    }
    const { shared } = request
    if (
      isTrajectoryUnknown(shared) ||
      typeof shared.messages !== 'number' ||
      typeof shared.characters !== 'number' ||
      shared.with !== partOf(before, 'conversation')?.fingerprint
    ) {
      return null
    }
    const { messages, characters } = shared
    least = messages < least.messages ? { messages, characters } : least
  }
  return Number.isFinite(least.messages) ? least : null
}

type Comparison = {
  /** In the order a provider reads the prompt. */
  changes: TraceCacheChange[]
  sameMessages: number | null
  /** Characters up to the first change. */
  sameStart: Known<number>
  /** Set when the conversation could not be compared. */
  isPartial: boolean
}

/** Compares `last` with `first`, given every request from the one to the other. */
function compared(
  first: RequestContext,
  last: RequestContext,
  requests: readonly RequestContext[]
): Comparison {
  const changes: TraceCacheChange[] = []
  let sameStart: Known<number> = 0
  let sameMessages: number | null = null
  let isPartial = false
  const add = (characters: Known<number>) => {
    if (changes.length === 0 && typeof sameStart === 'number') {
      sameStart = typeof characters === 'number' ? sameStart + characters : characters
    }
  }
  for (const part of PARTS) {
    const before = partOf(first, part)
    const now = partOf(last, part)
    if (part === 'conversation' && before && now) {
      const shared = sharedStart(requests)
      if (!shared || typeof first.messages !== 'number') {
        isPartial = true
        continue
      }
      add(shared.characters)
      if (shared.messages !== first.messages) {
        sameMessages = shared.messages
        changes.push(part)
      }
    } else if (before?.fingerprint === now?.fingerprint) {
      add(now?.characters ?? 0)
    } else {
      const loose = before?.loose !== undefined && before.loose === now?.loose
      changes.push((loose ? LOOSE_CHANGES[part] : undefined) ?? part)
    }
  }
  return { changes, sameMessages, sameStart, isPartial }
}

const modelOf = ({ model }: UsageEvent): string | null =>
  isTrajectoryUnknown(model) ? null : `${JSON.stringify(model.provider)} ${model.id}`

function elapsed(before: UsageEvent, now: UsageEvent): Known<number> {
  return typeof before.observedAt === 'string' && typeof now.observedAt === 'string'
    ? Math.max(0, Date.parse(now.observedAt) - Date.parse(before.observedAt))
    : { unknown: 'not_reported' }
}

const holdings = ({ event: { tokens }, isFinished }: LedgerRequest): number | null =>
  isFinished && typeof tokens.cacheRead === 'number' && typeof tokens.cacheWrite === 'number'
    ? tokens.cacheRead + tokens.cacheWrite
    : null

type CacheReuse = { cache: TraceCacheReading; sameStartTokens: Known<number> | null }

/**
 * `earlier` are the requests of the same conversation before `request`, oldest first, and `between`
 * is what happened since a given place in the history.
 */
export function cacheReuse(
  { event, isFinished }: LedgerRequest,
  earlier: readonly LedgerRequest[],
  between: (since: number) => readonly TrajectoryEvent[]
): CacheReuse {
  const read = event.tokens.cacheRead
  const previous = earlier.at(-1)
  if (!previous) {
    return { cache: { state: 'first' }, sameStartTokens: null }
  }
  // A request that failed reports nothing, but the cache still has what the one before it wrote.
  const isMeasured = isFinished && typeof read === 'number'
  const measuredAt = isMeasured ? earlier.findLastIndex((one) => holdings(one) !== null) : -1
  const from = measuredAt === -1 ? earlier.length - 1 : measuredAt
  const base = earlier[from] ?? previous
  const [first, last] = [contextOf(base.event), contextOf(event)]
  const recorded = [...earlier.slice(from), { event }].flatMap((one) => contextOf(one.event) ?? [])
  const comparison = first && last ? compared(first, last, recorded) : null
  const sameStartTokens: Known<number> =
    comparison && !(comparison.isPartial && comparison.changes.length === 0)
      ? typeof comparison.sameStart === 'number'
        ? Math.ceil(comparison.sameStart / CHARACTERS_PER_TOKEN)
        : comparison.sameStart
      : { unknown: comparison ? 'conversation_not_compared' : 'context_not_recorded' }

  const held = holdings(base)
  if (!isFinished || typeof read !== 'number') {
    const reason = isFinished ? 'usage_not_reported' : 'request_in_progress'
    return { cache: { state: 'unknown', reason }, sameStartTokens }
  }
  if (held === null) {
    return { cache: { state: 'unknown', reason: 'earlier_usage_not_reported' }, sameStartTokens }
  }
  if (held === 0 || read >= held) {
    const cache = held === 0 ? { state: 'nothing_held' as const } : { state: 'kept' as const, held }
    return { cache, sameStartTokens }
  }
  const [now, then] = [modelOf(event), modelOf(base.event)]
  const compacted = between(base.at).some(
    (one) => one.type === 'compaction' && one.outcome === 'success'
  )
  const changes: TraceCacheChange[] = [
    ...(now !== null && then !== null && now !== then ? (['model'] as const) : []),
    ...(comparison?.changes ?? (compacted ? (['compaction'] as const) : []))
  ]
  const [explanation, ...alsoChanged] = changes
  return {
    cache: {
      state: 'lost',
      held,
      lost: held - read,
      explanation: explanation ?? {
        unknown: !comparison
          ? 'context_not_recorded'
          : comparison.isPartial
            ? 'conversation_not_compared'
            : 'same_start'
      },
      alsoChanged,
      sameMessages: comparison?.sameMessages ?? null,
      elapsedMs: elapsed(base.event, event)
    },
    sameStartTokens
  }
}
