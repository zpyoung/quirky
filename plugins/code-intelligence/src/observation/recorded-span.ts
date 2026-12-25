import { isTrajectoryIdentifier, TRAJECTORY_REFERENCE_LIMIT } from '@quirky/plugin-sdk/trajectory'
import { allowedAttributes, isRecord } from './export-attributes'
import type { ObservedSpan } from './observation-contract'
import { observedName, spanIdentity } from './run-binding'

/** Where a span was recorded, after its export was found to belong to the approved run. */
export type SpanOrigin = { projectKey: string; binding: string; stream: string }

const SPAN_ATTRIBUTES = new Set([
  'quirky.operation.id',
  'quirky.step.id',
  'quirky.source.digest',
  'quirky.source.symbol',
  'quirky.sequence'
])
const MAX_DURATION_MICROS = 7n * 24n * 60n * 60n * 1_000_000n

const isHexId = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === length && /^(?!0+$)[0-9a-f]+$/i.test(value)

/** The identity of a span whose other fields can't be read, or null when it has none. */
export function identityOf(span: unknown, { binding }: SpanOrigin): string | null {
  return isRecord(span) && isHexId(span.traceId, 32) && isHexId(span.spanId, 16)
    ? spanIdentity(binding, span.traceId, span.spanId)
    : null
}

function nanosOf(value: unknown): bigint | null {
  if (typeof value === 'string') {
    return /^\d{1,20}$/.test(value) ? BigInt(value) : null
  }
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? BigInt(value) : null
}

function durationOf(start: unknown, end: unknown): ObservedSpan['durationMicros'] {
  const from = nanosOf(start)
  const to = nanosOf(end)
  if (end === undefined || to === 0n) {
    return { unknown: 'missing_end' }
  }
  const micros = from === null || to === null || to < from ? null : (to - from) / 1000n
  return micros === null || micros > MAX_DURATION_MICROS
    ? { unknown: 'invalid_time' }
    : Number(micros)
}

const STATUSES = new Map<unknown, ObservedSpan['status']>([
  [undefined, 'unset'],
  [0, 'unset'],
  ['STATUS_CODE_UNSET', 'unset'],
  [1, 'ok'],
  ['STATUS_CODE_OK', 'ok'],
  [2, 'error'],
  ['STATUS_CODE_ERROR', 'error']
])

function linksOf(links: unknown, { binding }: SpanOrigin): string[] | null {
  if (links === undefined) {
    return []
  }
  if (!Array.isArray(links)) {
    return null
  }
  const ids = new Set<string>()
  for (const link of links) {
    if (!isRecord(link) || !isHexId(link.traceId, 32) || !isHexId(link.spanId, 16)) {
      return null
    }
    ids.add(spanIdentity(binding, link.traceId, link.spanId))
  }
  return [...ids]
}

const isPositive = (value: unknown): boolean => typeof value === 'number' && value > 0
const isSymbolName = (value: unknown): value is string =>
  typeof value === 'string' && /^[^\s/\\]{1,256}$/.test(value)

/** What this format allows of one span, or null when an allowed field isn't valid. */
export function readSpan(
  span: unknown,
  origin: SpanOrigin
): { observed: ObservedSpan; omitted: number } | null {
  const id = identityOf(span, origin)
  if (!isRecord(span) || id === null || !isHexId(span.traceId, 32)) {
    return null
  }
  const { projectKey, binding, stream } = origin
  const attributes = allowedAttributes(span.attributes, SPAN_ATTRIBUTES)
  const links = linksOf(span.links, origin)
  const recorded = span.status ?? {}
  const status = isRecord(recorded) ? STATUSES.get(recorded.code) : undefined
  const root = [undefined, null, ''].some((none) => span.parentSpanId === none)
  if (!attributes || !links || !status || !(root || isHexId(span.parentSpanId, 16))) {
    return null
  }
  const parent = isHexId(span.parentSpanId, 16)
    ? spanIdentity(binding, span.traceId, span.parentSpanId)
    : null
  const { values } = attributes
  const operation = values.get('quirky.operation.id')
  const step = values.get('quirky.step.id')
  const file = values.get('quirky.source.digest')
  const symbol = values.get('quirky.source.symbol')
  const sequence = values.get('quirky.sequence')
  if (
    parent === id ||
    (operation !== undefined && !isTrajectoryIdentifier(operation)) ||
    (step !== undefined && !isTrajectoryIdentifier(step)) ||
    (file !== undefined && (typeof file !== 'string' || !/^[0-9a-f]{64}$/.test(file))) ||
    (symbol !== undefined && (!isSymbolName(symbol) || file === undefined)) ||
    (sequence !== undefined && !(Number.isSafeInteger(sequence) && isPositive(sequence)))
  ) {
    return null
  }
  const named = (kind: 'operation' | 'step', value: string | undefined) =>
    value === undefined ? null : observedName(projectKey, kind, value)
  const durationMicros = durationOf(span.startTimeUnixNano, span.endTimeUnixNano)
  const missing = [
    ...(typeof durationMicros === 'number' ? [] : [durationMicros.unknown]),
    ...(isPositive(span.droppedAttributesCount) ? ['dropped_attributes'] : []),
    ...(isPositive(span.droppedLinksCount) || links.length > TRAJECTORY_REFERENCE_LIMIT
      ? ['dropped_links']
      : [])
  ]
  const events = Array.isArray(span.events) ? span.events.length : 0
  const message = isRecord(recorded) && recorded.message ? 1 : 0
  return {
    observed: {
      id,
      trace: observedName(projectKey, 'trace', span.traceId.toLowerCase()),
      parent,
      links: links.slice(0, TRAJECTORY_REFERENCE_LIMIT),
      stream,
      sequence: typeof sequence === 'number' ? sequence : { unknown: 'not_reported' },
      durationMicros,
      status,
      operation: named('operation', operation),
      step: named('step', step),
      source:
        typeof file === 'string'
          ? {
              file: observedName(projectKey, 'file', file),
              symbol: typeof symbol === 'string' ? observedName(projectKey, 'symbol', symbol) : null
            }
          : null,
      coverage: { status: missing.length > 0 ? 'partial' : 'complete', missing }
    },
    omitted: attributes.omitted + events + message
  }
}
