import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import {
  TRACE_COST_LISTED,
  TRACE_COST_NAMED,
  TRACE_PRICED_WITH_CHILD,
  type TraceCacheChange,
  type TraceCostReport,
  type TraceOperation,
  type TracePrice,
  type TraceRequest,
  type TraceSpend,
  type TraceTokenKind,
  type TraceTokenSum
} from '../../shared/trace-cost'
import { endsPartlyCollectedTurn } from './collected-trace-events'
import { cacheReuse } from './trace-cache-reuse'
import { attemptKey, requestLedger, type LedgerRequest } from './trace-request-ledger'
import { repeatedReads } from './trace-repeated-reads'

const NOT_PUBLIC = 'fp:'

function sumOf(values: readonly Known<number>[]): number | null {
  const known = values.filter((value) => typeof value === 'number')
  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) : null
}

type SpentRequest = Pick<TraceRequest, 'tokens' | 'isFinished' | 'purpose' | 'price'>

/** The share of input that `requests` read from the cache, over those that reported all of both. */
function cacheReadRatio(requests: readonly SpentRequest[]): Known<number> {
  let [input, read, counted] = [0, 0, 0]
  for (const { tokens, isFinished, purpose } of requests) {
    // What a total adds to a child's requests can hold the cache reads of one and the input of another.
    const isWhole = isFinished && purpose !== 'child-rest'
    if (isWhole && typeof tokens.input === 'number' && typeof tokens.cacheRead === 'number') {
      input += tokens.input
      read += tokens.cacheRead
      counted += 1
    }
  }
  return input > 0
    ? read / input
    : { unknown: counted === requests.length ? 'no_input' : 'usage_not_reported' }
}

const basisKey = ({ currency, basis }: TracePrice): string => JSON.stringify([currency, basis])

function spendOf(requests: readonly SpentRequest[]): TraceSpend {
  const tokens = (kind: TraceTokenKind): TraceTokenSum => ({
    tokens: sumOf(requests.map((request) => request.tokens[kind])),
    unknownRequests: requests.filter(
      (request) => !request.isFinished || typeof request.tokens[kind] !== 'number'
    ).length
  })
  const prices = new Map<string, TraceSpend['prices'][number]>()
  const unpriced: SpentRequest[] = []
  for (const request of requests) {
    const { price } = request
    if (isTrajectoryUnknown(price)) {
      if (price.unknown !== TRACE_PRICED_WITH_CHILD) {
        unpriced.push(request)
      }
      continue
    }
    const held = prices.get(basisKey(price))
    prices.set(basisKey(price), {
      ...price,
      micros: price.micros + (held?.micros ?? 0),
      requests: 1 + (held?.requests ?? 0)
    })
  }
  return {
    requests: requests.length,
    tokens: {
      input: tokens('input'),
      output: tokens('output'),
      cacheRead: tokens('cacheRead'),
      cacheWrite: tokens('cacheWrite'),
      reasoning: tokens('reasoning')
    },
    prices: [...prices.values()],
    unpriced: {
      requests: unpriced.length,
      tokens: sumOf(unpriced.flatMap((request) => [request.tokens.input, request.tokens.output]))
    },
    cacheReadRatio: cacheReadRatio(requests)
  }
}

function groupedSpend<Name, Request extends SpentRequest>(
  requests: readonly Request[],
  nameOf: (request: Request) => Name
): { name: Name; spend: TraceSpend }[] {
  const groups = new Map<string, { name: Name; requests: Request[] }>()
  for (const request of requests) {
    const name = nameOf(request)
    const key = JSON.stringify(name)
    const group = groups.get(key) ?? { name, requests: [] }
    group.requests.push(request)
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => ({
    name: group.name,
    spend: spendOf(group.requests)
  }))
}

/** The spend of each attempt of a chat with that of its children, by the attempt's name. */
export function attemptSpend(
  events: readonly TrajectoryEvent[],
  session: string
): Map<string, TraceSpend> {
  const { requests, parents } = requestLedger(events, session)
  const names = new Map(
    events
      .filter(({ scope }) => scope.session === session)
      .map(({ scope }) => [attemptKey(scope), scope.attempt])
  )
  const root = (attempt: string): string => {
    const seen = new Set([attempt])
    let current = attempt
    for (;;) {
      const parent = parents.get(current)
      if (parent === undefined || seen.has(parent)) {
        return names.get(current) ?? current
      }
      seen.add(parent)
      current = parent
    }
  }
  return new Map(
    groupedSpend(
      requests.map((request) => ({ ...request, tokens: request.event.tokens })),
      ({ attempt }) => root(attempt)
    ).map(({ name, spend }) => [name, spend])
  )
}

function operationsIn(events: readonly TrajectoryEvent[]): TraceOperation[] {
  const operations = new Map<string, TraceOperation>()
  const add = (kind: TraceOperation['kind'], name: string | null) => {
    const key = `${kind} ${name}`
    operations.set(key, { kind, name, count: (operations.get(key)?.count ?? 0) + 1 })
  }
  for (const event of events) {
    if (event.type === 'tool' && event.phase === 'ended') {
      const { name } = event
      add('tool', typeof name === 'string' && !name.startsWith(NOT_PUBLIC) ? name : null)
    } else if (event.type === 'child' && event.phase === 'started') {
      add('child', null)
    } else if (event.type === 'compaction' && event.outcome === 'success') {
      add('compaction', null)
    }
  }
  return [...operations.values()]
}

/** `work` is in order, so its start is found by halving. */
function workBetween(
  work: readonly { event: TrajectoryEvent; at: number }[],
  since: number,
  until: number
): TrajectoryEvent[] {
  const firstAfter = (place: number): number => {
    let [low, high] = [0, work.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if ((work[middle]?.at ?? 0) > place) {
        high = middle
      } else {
        low = middle + 1
      }
    }
    return low
  }
  return work.slice(firstAfter(since), firstAfter(until - 1)).map(({ event }) => event)
}

const growthSince = (previous: LedgerRequest | undefined, request: LedgerRequest) => {
  if (!previous) {
    return null
  }
  if (!previous.isFinished || !request.isFinished) {
    return { unknown: 'request_in_progress' }
  }
  const before = previous.event.tokens.input
  const { input } = request.event.tokens
  return typeof before === 'number' && typeof input === 'number'
    ? input - before
    : { unknown: 'usage_not_reported' }
}

function cacheSums(requests: readonly TraceRequest[]): TraceCostReport['cache'] {
  const explanations = new Map<
    TraceCacheChange | null,
    TraceCostReport['cache']['explanations'][number]
  >()
  const sums = { compared: 0, losses: 0, lostTokens: 0, unknown: 0 }
  for (const { cache } of requests) {
    sums.compared += cache.state === 'kept' || cache.state === 'lost' ? 1 : 0
    sums.unknown += cache.state === 'unknown' ? 1 : 0
    if (cache.state === 'lost') {
      const change = isTrajectoryUnknown(cache.explanation) ? null : cache.explanation
      const held = explanations.get(change) ?? { change, losses: 0, lostTokens: 0 }
      held.losses += 1
      held.lostTokens += cache.lost
      explanations.set(change, held)
      sums.losses += 1
      sums.lostTokens += cache.lost
    }
  }
  return {
    ...sums,
    explanations: [...explanations.values()].sort((a, b) => b.lostTokens - a.lostTokens)
  }
}

/**
 * Reads a history as cost, prompt reuse and repeated reads. `events` are in the order they were last
 * revised, and `session` limits the report to one chat and its children.
 */
export function traceCostReport(
  events: readonly TrajectoryEvent[],
  session: string | null = null
): Omit<TraceCostReport, 'collection' | 'coverage'> {
  const ledger = requestLedger(events, session)
  const conversations = new Map<string, LedgerRequest[]>()
  const requests = ledger.requests.map((request): TraceRequest => {
    const { event, attempt, at, actor, purpose, turn, isFinished, price } = request
    // A summary or a child's total is no part of the conversation that a cache holds.
    const isAnswer = purpose === 'answer'
    const earlier = isAnswer ? (conversations.get(attempt) ?? []) : []
    const between = (since: number) => workBetween(ledger.work.get(attempt) ?? [], since, at)
    const previous = earlier.at(-1)
    const { cache, sameStartTokens } = isAnswer
      ? cacheReuse(request, earlier, between)
      : { cache: { state: 'first' as const }, sameStartTokens: null }
    const after = isAnswer ? operationsIn(between(previous?.at ?? -1)) : []
    if (isAnswer) {
      earlier.push(request)
      conversations.set(attempt, earlier)
    }
    return {
      id: event.id,
      at: event.observedAt,
      turn,
      actor,
      purpose,
      retry: typeof event.retryOf === 'string',
      model: event.model,
      isFinished,
      tokens: event.tokens,
      price,
      inputGrowth: isAnswer ? growthSince(previous, request) : null,
      after,
      cache,
      sameStartTokens
    }
  })
  const work = [...ledger.work.values()].map((held) => held.map(({ event }) => event))
  const groups = <Name>(nameOf: (request: TraceRequest) => Name) => groupedSpend(requests, nameOf)
  return {
    total: spendOf(requests),
    byModel: groups(({ model }) => model).map(({ name, spend }) => ({ model: name, spend })),
    byActor: groups(({ actor }) => actor).map(({ name, spend }) => ({ actor: name, spend })),
    byTurn: groups(({ turn }) => turn)
      .map(({ name, spend }) => ({ turn: name, spend }))
      .slice(-TRACE_COST_LISTED)
      .toReversed(),
    largestIncreases: requests
      .filter(({ inputGrowth }) => typeof inputGrowth === 'number' && inputGrowth > 0)
      .sort((left, right) => Number(right.inputGrowth) - Number(left.inputGrowth))
      .slice(0, TRACE_COST_NAMED),
    recentLosses: requests
      .filter(({ cache }) => cache.state === 'lost')
      .slice(-TRACE_COST_NAMED)
      .toReversed(),
    requests: requests.slice(-TRACE_COST_LISTED).toReversed(),
    cache: cacheSums(requests),
    repeatedReads: repeatedReads(work),
    childrenNotReported: ledger.childrenNotReported,
    childTotalsLeftOut: ledger.childTotalsLeftOut,
    turnsPartlyCollected: work.flat().filter(endsPartlyCollectedTurn).length,
    replays: ledger.replays
  }
}
