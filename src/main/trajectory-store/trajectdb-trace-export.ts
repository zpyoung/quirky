import {
  TraceStoreError,
  TraceStoreLostError,
  TraceStoreOfflineError,
  type TraceDelivery,
  type TraceStoreAdapter
} from '../trace-observation/trace-store-adapter'
import { observedSpans, type ObservedSpan } from './observed-span-rows'
import { literal, numberIn, resourceSpans } from './otlp-span-values'
import {
  isOverloaded,
  TrajectdbConnectionLostError,
  TrajectoryStoreError,
  type TrajectdbClient
} from './trajectdb-client'
import { TRAJECTDB_MAX_EVENTS } from './trajectdb-trajectory-store'
import type { TrajectoryStoreOwner } from './trajectory-store-owner'

const TRAJECTDB_TRACE_EXPORT = 'trajectdb'

const SERVICE = 'quirky-observe'
const OWN_SPANS = `attributes->'service.name' = '${SERVICE}'`
const COLLECTION = "attributes->'quirky.collection'"
const REQUEST_TIMEOUT_MS = 5_000
// These scan every row.
const DELETE_TIMEOUT_MS = 15_000
/** How long a write that was cut off can still land. */
const LATE_WRITE_MS = 10_000
/** Answers that say the spans themselves are wrong, so sending them again can't help. */
const UNACCEPTABLE = [400, 413, 422]

const keyOf = ({ traceId, spanId }: Pick<ObservedSpan, 'traceId' | 'spanId'>) =>
  `${traceId}.${spanId}`

const answered = (error: unknown): number =>
  error instanceof TrajectoryStoreError ? (error.reply?.status ?? 0) : 0

/** What the dispatcher needs to know of a failure, and none of its text. */
function storeFailure(error: unknown): unknown {
  if (!(error instanceof TrajectoryStoreError)) {
    return error
  }
  if (isOverloaded(error)) {
    return new TraceStoreError('busy', error.reply?.retryAfterMs ?? null)
  }
  if (error.reason === 'request_timeout') {
    return new TraceStoreError('timeout')
  }
  if (error instanceof TrajectdbConnectionLostError) {
    return new TraceStoreLostError()
  }
  return error.reason === 'not_running'
    ? new TraceStoreOfflineError()
    : new TraceStoreError('failed')
}

/**
 * Observe's copy in this host's TrajectDB. It asks which version of each span is held before it
 * writes, so a write whose answer got lost, or a delivery sent again, changes nothing.
 */
export function trajectdbTraceExport(
  owner: () => Pick<TrajectoryStoreOwner, 'connection' | 'onReady'>,
  { maxSpans = TRAJECTDB_MAX_EVENTS }: { maxSpans?: number } = {}
): TraceStoreAdapter {
  const purged = new Set<string>()
  let ready = () => {}
  let isWatching = false
  // Null after anything that may have changed it without an answer.
  let held: number | null = null
  const writeFromNow = () => ({ mayLandUntil: Date.now() + REQUEST_TIMEOUT_MS + LATE_WRITE_MS })
  // An answer to one says nothing about the others. The first stands for the process before this one.
  const unanswered = new Set([writeFromNow()])

  async function connected<T>(run: (client: TrajectdbClient) => Promise<T>): Promise<T> {
    const store = owner()
    if (!isWatching) {
      isWatching = true
      store.onReady(() => {
        held = null
        ready()
      })
    }
    try {
      const client = await store.connection()
      if (!client) {
        throw new TraceStoreOfflineError()
      }
      return await run(client)
    } catch (error) {
      throw storeFailure(error)
    }
  }

  async function countHeld(client: TrajectdbClient, signal: AbortSignal): Promise<number> {
    if (held === null) {
      const sql = `SELECT COUNT(*) AS n FROM spans WHERE ${OWN_SPANS}`
      const [row] = await client.query(sql, REQUEST_TIMEOUT_MS, signal)
      held = numberIn(row, 'n')
    }
    return held
  }

  async function heldVersions(
    client: TrajectdbClient,
    collection: string,
    spans: readonly ObservedSpan[],
    signal: AbortSignal
  ): Promise<Map<string, number>> {
    const ids = spans.map(({ spanId }) => literal(spanId)).join(', ')
    const rows = await client.query(
      `SELECT trace_id, span_id, attributes->'_version' AS version FROM spans` +
        ` WHERE ${OWN_SPANS} AND ${COLLECTION} = ${literal(collection)} AND span_id IN (${ids})`,
      REQUEST_TIMEOUT_MS,
      signal
    )
    return new Map(
      rows.map((row) => [
        keyOf({ traceId: String(row.trace_id), spanId: String(row.span_id) }),
        numberIn(row, 'version')
      ])
    )
  }

  function untilNoneCanLand(): number {
    const now = Date.now()
    for (const sent of unanswered) {
      if (sent.mayLandUntil <= now) {
        unanswered.delete(sent)
      }
    }
    return Math.max(0, ...Array.from(unanswered, ({ mayLandUntil }) => mayLandUntil - now))
  }

  /** Returns how many spans the store refused for good. */
  async function write(
    client: TrajectdbClient,
    collection: string,
    spans: readonly ObservedSpan[],
    signal: AbortSignal
  ): Promise<number> {
    if (spans.length === 0) {
      return 0
    }
    held = null
    const sent = writeFromNow()
    unanswered.add(sent)
    try {
      const payload = resourceSpans(
        SERVICE,
        spans.map(({ span }) => span)
      )
      const { accepted, rejected } = await client.ingest(payload, REQUEST_TIMEOUT_MS, signal)
      unanswered.delete(sent)
      if (rejected === 0 && (accepted ?? spans.length) === spans.length) {
        return 0
      }
      // It says how many it refused, not which.
      const kept = await heldVersions(client, collection, spans, signal)
      return spans.filter((span) => (kept.get(keyOf(span)) ?? 0) < span.version).length
    } catch (error) {
      if (answered(error) !== 0) {
        unanswered.delete(sent)
      }
      if (!UNACCEPTABLE.includes(answered(error))) {
        throw error
      }
      if (spans.length === 1) {
        return 1
      }
      const half = Math.ceil(spans.length / 2)
      const first = await write(client, collection, spans.slice(0, half), signal)
      return first + (await write(client, collection, spans.slice(half), signal))
    }
  }

  async function deliver(delivery: TraceDelivery, signal: AbortSignal) {
    const { collection } = delivery
    if (purged.has(collection)) {
      return { refused: 0 }
    }
    return connected(async (client) => {
      const spans = observedSpans(delivery)
      const versions = await heldVersions(client, collection, spans, signal)
      const due = spans.filter((span) => (versions.get(keyOf(span)) ?? 0) < span.version)
      const room = maxSpans - (await countHeld(client, signal))
      const added = due.filter((span) => !versions.has(keyOf(span)))
      const beyond = new Set(added.slice(Math.max(room, 0)))
      const taken = due.filter((span) => !beyond.has(span))
      return { refused: beyond.size + (await write(client, collection, taken, signal)) }
    })
  }

  async function remove(client: TrajectdbClient, condition: string, signal: AbortSignal) {
    held = null
    await client.query(
      `DELETE FROM spans WHERE ${OWN_SPANS} AND (${condition})`,
      DELETE_TIMEOUT_MS,
      signal
    )
  }

  return {
    id: TRAJECTDB_TRACE_EXPORT,
    holds: ['traces', 'index'],
    keepsDeletedBytes: true,
    onReady(listener) {
      ready = listener
    },
    deliver,
    async purge({ collections }, signal) {
      collections.forEach((collection) => purged.add(collection))
      const erased = `${COLLECTION} IN (${collections.map(literal).join(', ')})`
      if (collections.length > 0) {
        await connected(async (client) => {
          await remove(client, erased, signal)
          const sql = `SELECT COUNT(*) AS n FROM spans WHERE ${OWN_SPANS} AND ${erased}`
          const [left] = await client.query(sql, REQUEST_TIMEOUT_MS, signal)
          if (numberIn(left, 'n') !== 0) {
            throw new TraceStoreError('failed')
          }
        })
      }
      // A write cut off by this erase can land after the delete, so delete once more when it can't.
      const wait = untilNoneCanLand()
      if (wait > 0) {
        throw new TraceStoreError('busy', wait)
      }
    },
    async expire({ observer, collections }, signal) {
      const kept = collections.map(({ collection }) => literal(collection)).join(', ')
      const conditions = [
        ...(kept ? [`${COLLECTION} NOT IN (${kept})`] : ['1 = 1']),
        ...collections.map(
          ({ collection, receivedSince }) =>
            `(${COLLECTION} = ${literal(collection)}` +
            ` AND attributes->'quirky.received_ms' < ${Math.trunc(receivedSince)})`
        )
      ]
      await connected((client) =>
        remove(
          client,
          `attributes->'quirky.observer' = ${literal(observer)} AND (${conditions.join(' OR ')})`,
          signal
        )
      )
    }
  }
}
