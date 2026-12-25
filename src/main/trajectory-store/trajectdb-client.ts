import { z } from 'zod'
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseTextWithinLimit
} from '../../shared/fetch-response-body'
import type { TrajectoryStoreReason } from '../../shared/trajectory-store-status'

// Enough for one page of the largest events the contract allows.
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

export class TrajectoryStoreError extends Error {
  constructor(
    readonly reason: TrajectoryStoreReason,
    message: string,
    /** What the server answered, when it did. */
    readonly reply: Pick<TrajectdbReply, 'status' | 'retryAfterMs'> | null = null
  ) {
    super(message)
    this.name = 'TrajectoryStoreError'
  }
}

/** The connection broke before an answer. */
export class TrajectdbConnectionLostError extends TrajectoryStoreError {
  constructor() {
    super('request_failed', 'The TrajectDB connection failed.')
  }
}

const OVERLOADED = [429, 503]

/** It answered, and only asks for time. */
export const isOverloaded = (error: unknown): boolean =>
  error instanceof TrajectoryStoreError && OVERLOADED.includes(error.reply?.status ?? 0)

type TrajectdbReply = { status: number; body: string; retryAfterMs: number | null }

export type TrajectdbClient = {
  /** Rejects with `not_running` when nothing listens on the port. */
  request(
    path: string,
    options: {
      timeoutMs: number
      body?: unknown
      authenticated?: boolean
      /** Its own reason is thrown when it ends the request. */
      signal?: AbortSignal
    }
  ): Promise<TrajectdbReply>
  ingest(payload: unknown, timeoutMs: number, signal?: AbortSignal): Promise<IngestedSpans>
  query(sql: string, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>[]>
}

/** `accepted` is null for a server that names only what it rejected. */
type IngestedSpans = { accepted: number | null; rejected: number }

const QueryResult = z.object({ rows: z.array(z.record(z.string(), z.unknown())) })
const count = z.number().int().nonnegative()
// OTLP writes 64-bit integers as text. A coordinator of several instances spells its count its own way.
const IngestResult = z
  .object({
    acceptedSpans: count.optional(),
    accepted_spans: count.optional(),
    partialSuccess: z.object({ rejectedSpans: z.coerce.number().pipe(count).optional() }).optional()
  })
  .transform(({ acceptedSpans, accepted_spans, partialSuccess }): IngestedSpans => ({
    accepted: acceptedSpans ?? accepted_spans ?? null,
    rejected: partialSuccess?.rejectedSpans ?? 0
  }))

/** Seconds or a date, as HTTP allows. */
function retryAfterMs(response: Response): number | null {
  const header = response.headers.get('retry-after')
  const wait = Number(header) * 1000 || Date.parse(header ?? '') - Date.now()
  return wait > 0 ? wait : null
}

function isRefused(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : null
  return (
    typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ECONNREFUSED'
  )
}

function parsed<T>(schema: z.ZodType<T>, reply: TrajectdbReply): T {
  if (reply.status === 401) {
    throw new TrajectoryStoreError('credentials_rejected', 'TrajectDB refused the saved key.')
  }
  // The reply is not quoted: it can repeat the query, and this message is logged.
  if (reply.status !== 200) {
    const { status, retryAfterMs: wait } = reply
    throw new TrajectoryStoreError('request_failed', `TrajectDB answered ${status}.`, {
      status,
      retryAfterMs: wait
    })
  }
  try {
    return schema.parse(JSON.parse(reply.body))
  } catch {
    throw new TrajectoryStoreError('request_failed', 'TrajectDB sent an unreadable answer.')
  }
}

/** Talks to this host's own loopback only. Every call has a deadline and a size limit. */
export function createTrajectdbClient(port: number, apiKey: string): TrajectdbClient {
  const request: TrajectdbClient['request'] = async (
    path,
    { timeoutMs, body, authenticated = true, signal }
  ) => {
    const deadline = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(authenticated ? { authorization: `Bearer ${apiKey}` } : {}),
          'content-type': 'application/json'
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline
      })
      return {
        status: response.status,
        body: await readFetchResponseTextWithinLimit(response, MAX_RESPONSE_BYTES),
        retryAfterMs: retryAfterMs(response)
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof FetchResponseBodyTooLargeError) {
        throw new TrajectoryStoreError('request_failed', 'TrajectDB sent too large a response.')
      }
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new TrajectoryStoreError('request_timeout', 'TrajectDB did not answer in time.')
      }
      throw isRefused(error)
        ? new TrajectoryStoreError('not_running', 'Nothing listens on the TrajectDB port.')
        : new TrajectdbConnectionLostError()
    }
  }
  return {
    request,
    async ingest(payload, timeoutMs, signal) {
      return parsed(IngestResult, await request('/v1/traces', { timeoutMs, body: payload, signal }))
    },
    async query(sql, timeoutMs, signal) {
      const reply = await request('/api/v1/query', { timeoutMs, body: { query: sql }, signal })
      return parsed(QueryResult, reply).rows
    }
  }
}
