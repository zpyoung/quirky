// Turns sanitized trajectory events into the OTLP spans that TrajectDB maps to its own columns: one
// trace for each attempt, one span for each piece of work in it, however many events told of it.

import {
  isTrajectoryUnknown,
  projectTrajectory,
  type Known,
  type TrajectoryEvent,
  type TrajectoryOutcome
} from '../../packages/plugin-sdk/trajectory'
import type { HeldTraceEvent, TraceDelivery } from '../trace-observation/trace-store-adapter'
import { integer, spanDigest, text, type OtlpAttribute } from './otlp-span-values'

type AttemptKey = Pick<TrajectoryEvent['scope'], 'run' | 'attempt'>
type Usage = Extract<TrajectoryEvent, { type: 'usage' }>
type Link = { traceId: string; spanId: string; attributes: OtlpAttribute[] }

export type ObservedSpan = {
  traceId: string
  spanId: string
  /** Rises whenever an event of the span is new or revised, so the newest write is the one kept. */
  version: number
  span: unknown
}

const NANOS_PER_MS = 1_000_000n

const KINDS: Partial<Record<TrajectoryEvent['type'], string>> = {
  launch: 'AGENT',
  child: 'AGENT',
  usage: 'LLM',
  tool: 'TOOL'
}

const attemptKey = ({ run, attempt }: AttemptKey): string => JSON.stringify([run, attempt])
const isEdge = ({ type }: TrajectoryEvent): boolean => type === 'launch' || type === 'settlement'

export function observedTraceId(collection: string, { run, attempt }: AttemptKey): string {
  return spanDigest([collection, run, attempt], 32)
}

/** Without a `span`, the agent span that the whole attempt hangs on. */
export function observedSpanId(
  collection: string,
  { run, attempt }: AttemptKey,
  span?: string
): string {
  return spanDigest([collection, run, attempt, ...(span === undefined ? [] : [span])], 16)
}

/** Zero is a count, so an unknown value goes under a name of its own. */
function known<T extends string | number>(
  key: string,
  value: Known<T | null> | undefined
): OtlpAttribute[] {
  if (value === undefined || value === null) {
    return []
  }
  if (typeof value === 'object') {
    return [text(`${key}.unknown`, value.unknown)]
  }
  return [typeof value === 'number' ? integer(key, value) : text(key, value)]
}

const observedMs = ({ event, receivedAt }: HeldTraceEvent): number =>
  typeof event.observedAt === 'string' ? Date.parse(event.observedAt) : receivedAt

/** Equal start times would leave the steps unordered, so the source's sequence breaks the tie. */
function nanos(ms: number, { source }: TrajectoryEvent): string {
  const { sequence } = source
  const tie = typeof sequence === 'number' ? BigInt(sequence) % NANOS_PER_MS : 0n
  return String(BigInt(Math.trunc(ms)) * NANOS_PER_MS + tie)
}

function statusCode(outcome: Known<TrajectoryOutcome> | null): number {
  if (outcome === null || isTrajectoryUnknown(outcome)) {
    return 0
  }
  return outcome === 'success' ? 1 : 2
}

function modelAttributes({ model, charge, tokens, cost }: Usage): OtlpAttribute[] {
  const identity = isTrajectoryUnknown(model)
    ? known('gen_ai.request.model', model)
    : [...known('gen_ai.request.model', model.id), ...known('gen_ai.provider.name', model.provider)]
  // TrajectDB sums these, and a replayed answer was paid for once. `input` includes both caches.
  const prefix = charge === 'replayed' ? 'quirky.replayed' : 'gen_ai.usage'
  return [
    ...identity,
    ...known('quirky.charge', charge),
    ...known(`${prefix}.input_tokens`, tokens.input),
    ...known(`${prefix}.output_tokens`, tokens.output),
    ...known(`${prefix}.cache_read.input_tokens`, tokens.cacheRead),
    ...known(`${prefix}.cache_creation.input_tokens`, tokens.cacheWrite),
    ...known(`${prefix}.reasoning.output_tokens`, tokens.reasoning),
    ...costAttributes(cost, prefix)
  ]
}

/** TrajectDB guesses a cost from the model's name when it gets none, so say that none was known. */
function costAttributes(cost: Usage['cost'], prefix: string): OtlpAttribute[] {
  if (isTrajectoryUnknown(cost)) {
    return [text('quirky.cost.unknown', cost.unknown)]
  }
  return [
    text('quirky.cost.currency', cost.currency),
    text('quirky.cost.micros', cost.micros),
    text('quirky.cost.quality', cost.quality),
    ...(cost.currency === 'USD'
      ? [
          {
            key: `${prefix}.cost_usd`,
            value: { doubleValue: Number(cost.micros) / 1_000_000 }
          }
        ]
      : [])
  ]
}

function describe(event: TrajectoryEvent): { name: string; attributes: OtlpAttribute[] } {
  switch (event.type) {
    case 'usage': {
      const { model } = event
      return {
        name: isTrajectoryUnknown(model) ? 'chat' : `chat ${model.id}`,
        attributes: [text('gen_ai.operation.name', 'chat'), ...modelAttributes(event)]
      }
    }
    case 'tool':
      return {
        name: typeof event.name === 'string' ? `execute_tool ${event.name}` : 'execute_tool',
        attributes: [
          text('gen_ai.operation.name', 'execute_tool'),
          ...known('gen_ai.tool.name', event.name),
          text('gen_ai.tool.call.id', event.call),
          ...(event.phase === 'ended' ? known('quirky.duration_ms', event.durationMs) : [])
        ]
      }
    case 'child':
      return {
        name: 'invoke_agent',
        attributes: [
          text('gen_ai.operation.name', 'invoke_agent'),
          ...(isTrajectoryUnknown(event.child) ? known('quirky.child', event.child) : [])
        ]
      }
    case 'intervention':
      return { name: event.type, attributes: [text('quirky.intervention', event.action)] }
    case 'edit':
      return {
        name: event.type,
        attributes: [
          ...known('quirky.edit.file', event.file),
          ...known('quirky.edit.change', event.change),
          ...known('quirky.edit.added_lines', event.addedLines),
          ...known('quirky.edit.removed_lines', event.removedLines)
        ]
      }
    case 'compaction':
      return {
        name: event.type,
        attributes: [
          ...known('quirky.compaction.trigger', event.trigger),
          ...known('quirky.compaction.tokens_before', event.tokensBefore),
          ...known('quirky.compaction.tokens_after', event.tokensAfter)
        ]
      }
    case 'check':
      return {
        name: event.type,
        attributes: [text('quirky.check', event.check), text('quirky.check.status', event.status)]
      }
    case 'task':
      return { name: event.type, attributes: [text('quirky.task.phase', event.phase)] }
    case 'settlement':
      return { name: event.type, attributes: [text('quirky.settles', event.target)] }
    case 'launch':
      return { name: 'invoke_agent', attributes: [text('gen_ai.operation.name', 'invoke_agent')] }
  }
}

/** What places a span and says how far to trust it, the same for every kind. */
function placement(
  { observer, collection }: Pick<TraceDelivery, 'observer' | 'collection'>,
  events: readonly HeldTraceEvent[],
  outcome: Known<TrajectoryOutcome> | null
): OtlpAttribute[] {
  const { event } = events[0]
  const latest = events.at(-1)?.event ?? event
  const { scope, source, provenance } = event
  const missing = [...new Set(events.flatMap((held) => held.event.coverage.missing))].sort()
  const partial = events.find((held) => held.event.coverage.status !== 'complete')
  return [
    text('project_id', scope.project),
    text('gen_ai.conversation.id', scope.session),
    text('gen_ai.agent.name', provenance.producer),
    text('quirky.observer', observer),
    text('quirky.collection', collection),
    // The oldest, so nothing outlives its own limit in a span that later events renewed.
    integer('quirky.received_ms', Math.min(...events.map(({ receivedAt }) => receivedAt))),
    text('quirky.event', event.type),
    text('quirky.host', scope.host),
    text('quirky.run', scope.run),
    text('quirky.attempt', scope.attempt),
    ...known('quirky.branch', scope.branch),
    ...known('quirky.turn', scope.turn),
    ...known(
      'quirky.snapshot',
      event.snapshot && !isTrajectoryUnknown(event.snapshot) ? event.snapshot.id : event.snapshot
    ),
    text('quirky.source', source.id),
    text('quirky.epoch', source.epoch),
    ...known('quirky.sequence', source.sequence),
    ...(latest === event ? [] : known('quirky.sequence.last', latest.source.sequence)),
    text('quirky.coverage', partial ? partial.event.coverage.status : 'complete'),
    ...(missing.length > 0 ? [text('quirky.missing', missing.join(','))] : []),
    ...(outcome === null ? [] : known('quirky.outcome', outcome))
  ]
}

function link(collection: string, to: AttemptKey, kind: string, span?: string): Link {
  return {
    traceId: observedTraceId(collection, to),
    spanId: observedSpanId(collection, to, span),
    attributes: [text('quirky.link', kind)]
  }
}

function sealed(
  delivery: Pick<TraceDelivery, 'observer' | 'collection'>,
  events: readonly HeldTraceEvent[],
  {
    spanId,
    name,
    startNs,
    outcome,
    attributes,
    parentSpanId = null,
    links = [],
    kind
  }: {
    spanId: string
    name: string
    startNs: string
    outcome: Known<TrajectoryOutcome> | null
    attributes: OtlpAttribute[]
    parentSpanId?: string | null
    links?: Link[]
    kind: string
  }
): ObservedSpan {
  const last = endOf(events)
  const version = Math.max(...events.map(({ position }) => position))
  const traceId = observedTraceId(delivery.collection, last.event.scope)
  const endNs = nanos(observedMs(last), last.event)
  return {
    traceId,
    spanId,
    version,
    span: {
      traceId,
      spanId,
      ...(parentSpanId ? { parentSpanId } : {}),
      name,
      startTimeUnixNano: startNs,
      endTimeUnixNano: BigInt(endNs) > BigInt(startNs) ? endNs : startNs,
      status: { code: statusCode(outcome) },
      links,
      attributes: [
        text('openinference.span.kind', kind),
        ...attributes,
        ...placement(delivery, events, outcome),
        integer('_version', version)
      ]
    }
  }
}

/** The attempt as one agent call: its launch, and the last settlement as its outcome so far. */
function attemptSpan(
  delivery: TraceDelivery,
  edges: readonly HeldTraceEvent[],
  firstMs: number
): ObservedSpan {
  const { collection } = delivery
  const { event } = edges[0]
  const settled = edges.findLast((held) => held.event.type === 'settlement')?.event
  const launch = event.type === 'launch' ? event : null
  const origin = launch?.origin
  return sealed(delivery, edges, {
    spanId: observedSpanId(collection, event.scope),
    name: `invoke_agent ${launch?.agent ?? event.provenance.producer}`,
    kind: 'AGENT',
    // Before the first thing in it, which can share its time or be all that is left of the start.
    startNs: String(BigInt(Math.trunc(firstMs)) * NANOS_PER_MS),
    outcome: settled?.type === 'settlement' ? settled.outcome : { unknown: 'missing_settlement' },
    attributes: [
      text('gen_ai.operation.name', 'invoke_agent'),
      origin ? text('quirky.origin', origin.kind) : text('quirky.origin.unknown', 'missing_launch')
    ],
    links: origin && 'parent' in origin ? [link(collection, origin.parent, origin.kind)] : []
  })
}

type Lookup = {
  spans: Map<string, HeldTraceEvent[]>
  calls: Map<string, string>
}

const isStart = (event: TrajectoryEvent): boolean => 'phase' in event && event.phase === 'started'

/** What says most about the work: its newest ending, or else the newest event. */
const endOf = (events: readonly HeldTraceEvent[]): HeldTraceEvent =>
  events.findLast(({ event }) => !isStart(event)) ?? events.at(-1) ?? events[0]

const spanKey = (scope: AttemptKey, span: string): string => `${attemptKey(scope)}${span}`

/** Pi revises a call's start while it runs, which moves that event's time, so the end counts back. */
function startOf(events: readonly HeldTraceEvent[], { spans }: Lookup): string {
  const [first] = events
  const { event } = first
  const seen = observedMs(first)
  const end = endOf(events)
  const isMoved = !isStart(event) || event.revision > 1
  if (!isMoved || end.event.type !== 'tool' || end.event.phase !== 'ended') {
    return nanos(seen, event)
  }
  const { durationMs: duration } = end.event
  if (typeof duration !== 'number') {
    return nanos(seen, event)
  }
  const parent =
    typeof event.parentSpan === 'string' ? spans.get(spanKey(event.scope, event.parentSpan)) : null
  const asked = parent ? observedMs(parent[0]) : 0
  return nanos(Math.min(seen, Math.max(observedMs(end) - duration, asked)), event)
}

function workSpan(
  delivery: TraceDelivery,
  events: readonly HeldTraceEvent[],
  lookup: Lookup
): ObservedSpan {
  const { collection } = delivery
  const { event } = events[0]
  const { scope, span, parentSpan } = event
  const { event: latest } = endOf(events)
  const { nodes } = projectTrajectory(events.map((held) => held.event)).attempts[0]
  const node = nodes.find(({ type }) => type === event.type) ?? nodes[0]
  const { name, attributes } = describe(latest)
  const links: Link[] = []
  if (event.type === 'child' && !isTrajectoryUnknown(event.child)) {
    links.push(link(collection, event.child, 'child'))
  }
  const { retryOf } = node
  const repeated = typeof retryOf === 'string' ? retryOf.slice(retryOf.indexOf(':') + 1) : null
  const original =
    repeated === null ? undefined : lookup.calls.get(spanKey(scope, `${event.type}:${repeated}`))
  if (original !== undefined) {
    links.push(link(collection, scope, 'retry', original))
    attributes.push(text('quirky.retry_of', observedSpanId(collection, scope, original)))
  } else if (repeated !== null) {
    attributes.push(text('quirky.retry_of.unknown', 'missing_original'))
  } else if (typeof retryOf === 'object' && retryOf !== null) {
    attributes.push(text('quirky.retry_of.unknown', retryOf.unknown))
  }
  if (typeof parentSpan === 'object' && parentSpan !== null) {
    attributes.push(text('quirky.parent.unknown', parentSpan.unknown))
  }
  if (event.type === 'tool') {
    const refused = latest.type === 'tool' && latest.phase === 'ended' && latest.durationMs
    const neverRan = typeof refused === 'object' && refused.unknown === 'never_ran'
    attributes.push(...(neverRan ? [text('quirky.executed', 'no')] : []))
  }
  return sealed(delivery, events, {
    spanId: observedSpanId(collection, scope, span),
    parentSpanId: observedSpanId(
      collection,
      scope,
      typeof parentSpan === 'string' ? parentSpan : undefined
    ),
    name,
    kind: KINDS[event.type] ?? 'CHAIN',
    startNs: startOf(events, lookup),
    outcome: node.outcome,
    attributes,
    links
  })
}

/** The spans that this delivery's events changed, each whole, since a write replaces the span. */
export function observedSpans(delivery: TraceDelivery): ObservedSpan[] {
  const { held, events } = delivery
  const lookup: Lookup = { spans: new Map(), calls: new Map() }
  const edges = new Map<string, HeldTraceEvent[]>()
  const firstMs = new Map<string, number>()
  for (const entry of held) {
    const { event } = entry
    const key = spanKey(event.scope, event.span)
    lookup.spans.set(key, [...(lookup.spans.get(key) ?? []), entry])
    if (event.type === 'tool' || event.type === 'usage') {
      const id = event.type === 'tool' ? event.call : event.inference
      lookup.calls.set(spanKey(event.scope, `${event.type}:${id}`), event.span)
    }
    const attempt = attemptKey(event.scope)
    firstMs.set(attempt, Math.min(firstMs.get(attempt) ?? Infinity, observedMs(entry)))
    if (isEdge(event)) {
      edges.set(attempt, [...(edges.get(attempt) ?? []), entry])
    }
  }
  const changed = new Set(
    events.flatMap(({ type, scope, span }) => (type === 'launch' ? [] : [spanKey(scope, span)]))
  )
  return [
    ...Array.from(edges, ([attempt, entries]) =>
      attemptSpan(delivery, entries, firstMs.get(attempt) ?? observedMs(entries[0]))
    ),
    ...[...changed].map((key) => workSpan(delivery, lookup.spans.get(key) ?? [], lookup))
  ]
}
