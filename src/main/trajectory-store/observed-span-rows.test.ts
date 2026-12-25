import { expect, it } from 'vitest'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { TRAJECTORY_SCENARIOS } from '../../packages/plugin-sdk/trajectory-fixtures'
import type { TraceDelivery } from '../trace-observation/trace-store-adapter'
import { observedSpanId, observedSpans, observedTraceId } from './observed-span-rows'

type Span = {
  name: string
  spanId: string
  parentSpanId?: string
  startTimeUnixNano: string
  endTimeUnixNano: string
  status: { code: number }
  links: { traceId: string; spanId: string }[]
  attributes: { key: string; value: Record<string, unknown> }[]
}

const ALL = TRAJECTORY_SCENARIOS.flatMap(({ deliveries }) => deliveries)

function find<T extends TrajectoryEvent['type']>(type: T) {
  const event = ALL.find((each) => each.type === type)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the line above compared the type, and the assertion below fails without one.
  return event as Extract<TrajectoryEvent, { type: T }>
}

const usage = find('usage')
const tool = find('tool')
const launch = find('launch')

const call = { ...tool, parentSpan: null, retryOf: null }
const started = (changes: Record<string, unknown> = {}) => ({
  ...call,
  phase: 'started',
  ...changes
})
const ended = (outcome: 'success' | 'failure', changes: Record<string, unknown> = {}) => ({
  ...call,
  phase: 'ended',
  outcome,
  durationMs: 5,
  ...changes
})

function spansOf(held: readonly unknown[], events = held): Span[] {
  const entries = held.map((event, index) => ({ position: index + 1, receivedAt: 1000, event }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the events are SDK fixtures with fields replaced by others of the contract.
  const delivery = {
    version: 1,
    observer: 'observer',
    collection: 'collection',
    policyVersion: 1,
    retainUntil: '',
    events,
    held: entries
  } as unknown as TraceDelivery
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this is the shape under test, and each expectation reads it.
  return observedSpans(delivery).map(({ span }) => span as Span)
}

const values = ({ attributes }: Span): Record<string, unknown> =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, Object.values(value)[0]]))

it('replaces a call’s row with one for its whole story', () => {
  const [running] = spansOf([started()])
  const [done] = spansOf([started(), ended('failure', { id: 'end' })], [ended('failure')])

  expect(done!.spanId).toBe(running!.spanId)
  expect(running!.status.code).toBe(0)
  expect(done!.status.code).toBe(2)
  expect(values(running!)._version).toBe('1')
  expect(values(done!)).toMatchObject({ _version: '2', 'quirky.outcome': 'failure' })
})

it('hangs work on the request it came from, and on the attempt without one', () => {
  const [, orphan, child] = spansOf([
    launch,
    { ...usage, scope: launch.scope, parentSpan: null },
    started({ scope: launch.scope, parentSpan: usage.span })
  ])

  expect(orphan!.parentSpanId).toBe(observedSpanId('collection', launch.scope))
  expect(child!.parentSpanId).toBe(orphan!.spanId)
})

it('starts an attempt whose launch is gone with the oldest of its work', () => {
  const at = (second: number) => ({ observedAt: `2026-12-24T12:00:0${second}.000Z` })
  const settlement = { ...find('settlement'), scope: launch.scope, ...at(5) }
  const work = started({ scope: launch.scope, ...at(1) })
  const [attempt] = spansOf([work, settlement], [settlement])

  expect(attempt!.startTimeUnixNano).toBe(`${Date.parse(at(1).observedAt)}000000`)
  expect(values(attempt!)['quirky.origin.unknown']).toBe('missing_launch')
})

it('links a retry to the call it repeats, and says so when that call is gone', () => {
  const repeats = started({ id: 'retry', call: 'second', span: 'second-span', retryOf: tool.call })
  const [, linked] = spansOf([started(), repeats])
  const [alone] = spansOf([repeats])

  const original = observedSpanId('collection', tool.scope, tool.span)
  expect(linked!.links).toMatchObject([
    { traceId: observedTraceId('collection', tool.scope), spanId: original }
  ])
  expect(values(linked!)['quirky.retry_of']).toBe(original)
  expect(alone!.links).toEqual([])
  expect(values(alone!)['quirky.retry_of.unknown']).toBe('missing_original')
})

it('links a delegated task to the child’s own attempt, under the call’s parent', () => {
  const child = find('child')
  const attempt = { ...child.scope, host: 'other', session: 'other', run: 'r', attempt: 'a' }
  const [, span] = spansOf([
    { ...launch, scope: child.scope },
    { ...child, parentSpan: null, child: attempt }
  ])

  expect(span!.links).toMatchObject([
    {
      traceId: observedTraceId('collection', attempt),
      spanId: observedSpanId('collection', attempt)
    }
  ])
  expect(span!.parentSpanId).toBe(observedSpanId('collection', child.scope))
})

it('never sends unknown usage as zero, or a replayed charge as a new one', () => {
  const tokens = {
    input: 10,
    output: { unknown: 'not_reported' },
    cacheRead: 4,
    cacheWrite: 0,
    reasoning: { unknown: 'not_reported' }
  }
  const [paid] = spansOf([{ ...usage, charge: 'new', tokens }])
  const [replayed] = spansOf([{ ...usage, charge: 'replayed', tokens }])

  expect(values(paid!)).toMatchObject({
    'gen_ai.usage.input_tokens': '10',
    'gen_ai.usage.output_tokens.unknown': 'not_reported',
    'gen_ai.usage.cache_read.input_tokens': '4'
  })
  expect(values(paid!)).not.toHaveProperty(['gen_ai.usage.output_tokens'])
  expect(Object.keys(values(replayed!)).some((key) => key.startsWith('gen_ai.usage.'))).toBe(false)
  expect(values(replayed!)['quirky.replayed.input_tokens']).toBe('10')
})

it('keeps the source’s order when events share a millisecond', () => {
  const at = (sequence: number) => ({ source: { ...tool.source, sequence } })
  const spans = spansOf([
    started({ ...at(2), id: 'b', span: 'b' }),
    started({ ...at(1), id: 'a', span: 'a' })
  ])

  const [second, first] = spans.map((span) => BigInt(span.startTimeUnixNano))
  expect(second! > first!).toBe(true)
  expect(spans.every((span) => span.endTimeUnixNano >= span.startTimeUnixNano)).toBe(true)
})
