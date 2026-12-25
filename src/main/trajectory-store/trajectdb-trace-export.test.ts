import { afterEach, expect, it, vi } from 'vitest'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { TRAJECTORY_SCENARIOS } from '../../packages/plugin-sdk/trajectory-fixtures'
import {
  TraceStoreLostError,
  type TraceDelivery,
  type TracePurgeNotice
} from '../trace-observation/trace-store-adapter'
import { observedSpans, type ObservedSpan } from './observed-span-rows'
import {
  TrajectdbConnectionLostError,
  TrajectoryStoreError,
  type TrajectdbClient
} from './trajectdb-client'
import { trajectdbTraceExport } from './trajectdb-trace-export'

const TOOL = TRAJECTORY_SCENARIOS.flatMap(({ deliveries }) => deliveries).find(
  (event) => event.type === 'tool' && event.phase === 'started'
)!
const SIGNAL = new AbortController().signal
const NOTICE: TracePurgeNotice = {
  version: 1,
  purge: 'purge',
  collections: ['collection'],
  requestedAt: ''
}

function delivery(count: number): TraceDelivery {
  const events: TrajectoryEvent[] = Array.from({ length: count }, (_, index) => ({
    ...TOOL,
    id: `event-${index}`,
    span: `span-${index}`
  }))
  return {
    version: 1,
    observer: 'observer',
    collection: 'collection',
    policyVersion: 1,
    retainUntil: '',
    events,
    held: events.map((event, index) => ({ position: index + 1, receivedAt: 1000, event }))
  }
}

type Reply = { accepted: number | null; rejected: number }

/** Keeps what `ingest` lets through. The real program runs in run-trace-export-checks.mjs. */
function fakeStore(ingest: (spans: ObservedSpan[], keep: (kept: ObservedSpan[]) => void) => Reply) {
  const rows = new Map<string, ObservedSpan>()
  const sent: string[][] = []
  const all = new Map(observedSpans(delivery(20)).map((span) => [span.spanId, span]))
  const client: TrajectdbClient = {
    request: () => Promise.reject(new Error('unused')),
    async ingest(payload) {
      const spanIds = [...JSON.stringify(payload).matchAll(/"spanId":"(\w+)"/g)].map(
        ([, id]) => id!
      )
      sent.push(spanIds)
      return ingest(
        spanIds.map((id) => all.get(id)!),
        (kept) => kept.forEach((span) => rows.set(span.spanId, span))
      )
    },
    async query(sql) {
      if (sql.startsWith('DELETE')) {
        rows.clear()
        return []
      }
      if (sql.includes('COUNT(*)')) {
        return [{ n: rows.size }]
      }
      return [...rows.values()]
        .filter(({ spanId }) => sql.includes(spanId))
        .map(({ traceId, spanId, version }) => ({ trace_id: traceId, span_id: spanId, version }))
    }
  }
  const owner = { connection: async () => client, onReady: () => {} }
  return { rows, sent, owner: () => owner }
}

afterEach(() => {
  vi.useRealTimers()
})

const answers = (status: number, retryAfterMs: number | null = null) =>
  new TrajectoryStoreError('request_failed', 'refused', { status, retryAfterMs })

it('sends nothing that a write without an answer already left there', async () => {
  const store = fakeStore((spans, keep) => {
    keep(spans)
    throw new TrajectoryStoreError('request_timeout', 'late')
  })
  const exporter = trajectdbTraceExport(store.owner)

  await expect(exporter.deliver(delivery(3), SIGNAL)).rejects.toMatchObject({ failure: 'timeout' })
  expect(await exporter.deliver(delivery(3), SIGNAL)).toEqual({ refused: 0 })
  expect(store.sent).toHaveLength(1)
  expect(store.rows.size).toBe(3)
})

it('passes on how long an overloaded store wants to be left alone', async () => {
  const store = fakeStore(() => {
    throw answers(429, 7000)
  })

  await expect(
    trajectdbTraceExport(store.owner).deliver(delivery(1), SIGNAL)
  ).rejects.toMatchObject({ failure: 'busy', retryAfterMs: 7000 })
})

it('says when the store broke off a write', async () => {
  const store = fakeStore(() => {
    throw new TrajectdbConnectionLostError()
  })

  await expect(
    trajectdbTraceExport(store.owner).deliver(delivery(1), SIGNAL)
  ).rejects.toBeInstanceOf(TraceStoreLostError)
})

it('counts what a partial success left out, and sends none of it again', async () => {
  const store = fakeStore((spans, keep) => {
    keep(spans.slice(1))
    return { accepted: null, rejected: 1 }
  })

  expect(await trajectdbTraceExport(store.owner).deliver(delivery(4), SIGNAL)).toEqual({
    refused: 1
  })
  expect(store.sent).toHaveLength(1)
})

it('finds the one span that makes a whole request unacceptable', async () => {
  const [, , bad] = observedSpans(delivery(6))
  const store = fakeStore((spans, keep) => {
    if (spans.some(({ spanId }) => spanId === bad!.spanId)) {
      throw answers(400)
    }
    keep(spans)
    return { accepted: spans.length, rejected: 0 }
  })

  expect(await trajectdbTraceExport(store.owner).deliver(delivery(6), SIGNAL)).toEqual({
    refused: 1
  })
  expect(store.rows.size).toBe(5)
})

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms)

it('confirms an erase only when a write it cut off can no longer land', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const store = fakeStore((spans, keep) => {
    keep(spans)
    throw new TrajectoryStoreError('request_timeout', 'late')
  })
  const exporter = trajectdbTraceExport(store.owner)
  pass(60_000)
  await exporter.deliver(delivery(2), SIGNAL).catch(() => {})

  await expect(exporter.purge(NOTICE, SIGNAL)).rejects.toMatchObject({ failure: 'busy' })
  expect(store.rows.size).toBe(0)
  await exporter.deliver(delivery(2), SIGNAL)
  expect(store.sent).toHaveLength(1)
  pass(15_000)
  await exporter.purge(NOTICE, SIGNAL)
})

it('waits for a write without an answer even after its retry was answered', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  let isFirst = true
  const store = fakeStore((spans, keep) => {
    if (isFirst) {
      isFirst = false
      throw new TrajectoryStoreError('request_timeout', 'late')
    }
    keep(spans)
    return { accepted: spans.length, rejected: 0 }
  })
  const exporter = trajectdbTraceExport(store.owner)
  pass(60_000)
  await exporter.deliver(delivery(2), SIGNAL).catch(() => {})
  pass(5_000)
  await exporter.deliver(delivery(2), SIGNAL)
  expect(store.rows.size).toBe(2)

  await expect(exporter.purge(NOTICE, SIGNAL)).rejects.toMatchObject({
    failure: 'busy',
    retryAfterMs: 10_000
  })
  pass(10_000)
  await exporter.purge(NOTICE, SIGNAL)
})

it('waits for what the process before it may have sent', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const exporter = trajectdbTraceExport(fakeStore(() => ({ accepted: 0, rejected: 0 })).owner)

  await expect(exporter.purge(NOTICE, SIGNAL)).rejects.toMatchObject({ failure: 'busy' })
  pass(15_000)
  await exporter.purge(NOTICE, SIGNAL)
})

it('is offline while no store is connected', async () => {
  const owner = { connection: async () => null, onReady: () => {} }

  await expect(
    trajectdbTraceExport(() => owner).deliver(delivery(1), SIGNAL)
  ).rejects.toMatchObject({ failure: 'offline' })
})
