import { createServer, type Server } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { createTrajectdbClient, TrajectdbConnectionLostError } from './trajectdb-client'

let server: Server | null = null

afterEach(() => {
  server?.closeAllConnections()
  server?.close()
})

/** Answers every request the same way. */
async function clientOf(status: number, body: unknown, headers: Record<string, string> = {}) {
  const listening = createServer((_request, response) => {
    response.writeHead(status, headers).end(JSON.stringify(body))
  })
  server = listening
  await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve))
  const address = listening.address()
  if (!address || typeof address === 'string') {
    throw new Error('No port')
  }
  return createTrajectdbClient(address.port, 'key')
}

it.each([
  [{ acceptedSpans: 3 }, { accepted: 3, rejected: 0 }],
  [{ accepted_spans: 2 }, { accepted: 2, rejected: 0 }],
  [{ partialSuccess: {} }, { accepted: null, rejected: 0 }],
  [{ partialSuccess: { rejectedSpans: '2', errorMessage: 'no' } }, { accepted: null, rejected: 2 }]
])('reads how much of an export %j was kept', async (body, expected) => {
  expect(await (await clientOf(200, body)).ingest({}, 5000)).toEqual(expected)
})

it.each([
  [{ 'retry-after': '3' }, 3000],
  [{ 'retry-after': 'soon' }, null],
  [{}, null]
])('reads the wait that a refusal with %j asks for', async (headers, retryAfterMs) => {
  await expect((await clientOf(429, {}, headers)).ingest({}, 5000)).rejects.toMatchObject({
    reason: 'request_failed',
    reply: { status: 429, retryAfterMs }
  })
})

it('tells a connection that broke from any answer', async () => {
  const client = await clientOf(500, {})
  await expect(client.ingest({}, 5000)).rejects.not.toBeInstanceOf(TrajectdbConnectionLostError)
  server!.removeAllListeners('request').on('request', (request) => request.socket.destroy())

  await expect(client.ingest({}, 5000)).rejects.toBeInstanceOf(TrajectdbConnectionLostError)
})

it('ends a request with the caller’s own reason', async () => {
  const client = await clientOf(200, {})

  await expect(client.ingest({}, 5000, AbortSignal.abort('erased'))).rejects.toBe('erased')
})
