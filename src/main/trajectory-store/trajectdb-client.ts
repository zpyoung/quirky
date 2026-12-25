import { z } from 'zod'
import type { TrajectoryStoreReason } from '../../shared/trajectory-store-status'

// Enough for one page of the largest events the contract allows.
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

export class TrajectoryStoreError extends Error {
  constructor(
    readonly reason: TrajectoryStoreReason,
    message: string
  ) {
    super(message)
    this.name = 'TrajectoryStoreError'
  }
}

type TrajectdbReply = { status: number; body: string }

export type TrajectdbClient = {
  /** Rejects with `not_running` when nothing listens on the port. */
  request(
    path: string,
    options: { timeoutMs: number; body?: unknown; authenticated?: boolean }
  ): Promise<TrajectdbReply>
  ingest(payload: unknown, timeoutMs: number): Promise<number>
  query(sql: string, timeoutMs: number): Promise<Record<string, unknown>[]>
}

const QueryResult = z.object({ rows: z.array(z.record(z.string(), z.unknown())) })
const IngestResult = z.object({ acceptedSpans: z.number().int().nonnegative() })

async function readBounded(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      throw new TrajectoryStoreError('request_failed', 'TrajectDB sent too large a response.')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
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
    throw new TrajectoryStoreError('request_failed', `TrajectDB answered ${reply.status}.`)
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
    { timeoutMs, body, authenticated = true }
  ) => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(authenticated ? { authorization: `Bearer ${apiKey}` } : {}),
          'content-type': 'application/json'
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
      })
      return { status: response.status, body: await readBounded(response) }
    } catch (error) {
      if (error instanceof TrajectoryStoreError) {
        throw error
      }
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new TrajectoryStoreError('request_timeout', 'TrajectDB did not answer in time.')
      }
      throw isRefused(error)
        ? new TrajectoryStoreError('not_running', 'Nothing listens on the TrajectDB port.')
        : new TrajectoryStoreError('request_failed', 'The TrajectDB connection failed.')
    }
  }
  return {
    request,
    async ingest(payload, timeoutMs) {
      const reply = await request('/v1/traces', { timeoutMs, body: payload })
      return parsed(IngestResult, reply).acceptedSpans
    },
    async query(sql, timeoutMs) {
      const reply = await request('/api/v1/query', { timeoutMs, body: { query: sql } })
      return parsed(QueryResult, reply).rows
    }
  }
}
