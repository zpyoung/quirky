import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginHostServiceError } from './plugin-host-method-bindings'
import { startPluginServiceEvents, type PluginServiceSseEvent } from './plugin-service-events'
import { proxyServiceFetch, SERVICE_PROXY_MAX_BYTES } from './plugin-service-proxy'

const servers: Server[] = []

async function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('server has no port')
  }
  return address.port
}

function errorCode(error: unknown): string | null {
  return error instanceof PluginHostServiceError ? error.code : null
}

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        })
    )
  )
})

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error
  )
}

describe('proxyServiceFetch', () => {
  it('sets Host and the service token, and drops panel-supplied identity headers', async () => {
    let seen: IncomingHttpHeaders = {}
    const port = await listen((request, response) => {
      seen = request.headers
      response.setHeader('Set-Cookie', 'sid=1')
      response.setHeader('X-Upstream', 'yes')
      response.end('ok')
    })
    const result = await proxyServiceFetch({
      endpoint: { port, token: 'tok' },
      path: '/x',
      init: {
        headers: {
          Host: 'evil.example',
          Cookie: 'a=b',
          'X-Quirky-Service-Token': 'forged',
          'x-quirky-other': '1',
          'X-Custom': 'kept'
        }
      }
    })
    expect(seen.host).toBe(`127.0.0.1:${port}`)
    expect(seen['x-quirky-service-token']).toBe('tok')
    expect(seen.cookie).toBeUndefined()
    expect(seen['x-quirky-other']).toBeUndefined()
    expect(seen['x-custom']).toBe('kept')
    expect(result.body).toBe('ok')
    expect(result.headers['x-upstream']).toBe('yes')
    expect(result.headers['set-cookie']).toBeUndefined()
  })

  it('returns a redirect as the result instead of following it', async () => {
    let followed = false
    const port = await listen((request, response) => {
      if (request.url === '/final') {
        followed = true
      }
      response.writeHead(302, { Location: '/final' }).end()
    })
    const result = await proxyServiceFetch({ endpoint: { port, token: 't' }, path: '/start' })
    expect(result.status).toBe(302)
    expect(result.headers.location).toBe('/final')
    expect(followed).toBe(false)
  })

  it('rejects a response body over 1 MiB without returning a partial body', async () => {
    const port = await listen((_request, response) => {
      response.write(Buffer.alloc(SERVICE_PROXY_MAX_BYTES))
      response.end(Buffer.alloc(16))
    })
    const error = await rejection(
      proxyServiceFetch({ endpoint: { port, token: 't' }, path: '/big' })
    )
    expect(errorCode(error)).toBe('payload_too_large')
  })

  it('rejects a request body over 1 MiB before contacting the service', async () => {
    const fetchImpl = vi.fn()
    const error = await rejection(
      proxyServiceFetch({
        endpoint: { port: 1, token: 't' },
        path: '/upload',
        init: { method: 'POST', body: 'a'.repeat(SERVICE_PROXY_MAX_BYTES + 1) },
        fetchImpl
      })
    )
    expect(errorCode(error)).toBe('payload_too_large')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('answers service_timeout when the service does not respond within the deadline', async () => {
    vi.useFakeTimers()
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted')))
      })
    const pending = rejection(
      proxyServiceFetch({
        endpoint: { port: 1, token: 't' },
        path: '/slow',
        fetchImpl
      })
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(errorCode(await pending)).toBe('service_timeout')
  })

  it('answers service_unavailable when the connection fails', async () => {
    const port = await listen((_request, response) => response.end())
    await Promise.all(
      servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))
    )
    const error = await rejection(proxyServiceFetch({ endpoint: { port, token: 't' }, path: '/' }))
    expect(errorCode(error)).toBe('service_unavailable')
  })
})

describe('startPluginServiceEvents', () => {
  it('parses events and reconnects with Last-Event-ID', async () => {
    const lastEventIds: (string | string[] | undefined)[] = []
    const port = await listen((request, response) => {
      lastEventIds.push(request.headers['last-event-id'])
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (lastEventIds.length === 1) {
        response.end(
          'event: items-updated\r\ndata: one\r\nid: 7\r\n\r\n: comment\n\ndata: a\ndata: b\n\n'
        )
      } else {
        response.write('event: second\ndata: two\nid: 8\n\n')
      }
    })
    const events: PluginServiceSseEvent[] = []
    const stop = startPluginServiceEvents({
      endpoint: { port, token: 't' },
      path: '/events',
      onEvent: (event) => events.push(event),
      log: () => undefined,
      reconnectDelaysMs: [10]
    })
    await vi.waitFor(() => expect(events).toHaveLength(3), { timeout: 5_000 })
    stop()
    expect(events).toEqual([
      { event: 'items-updated', data: 'one', id: '7' },
      { event: 'message', data: 'a\nb' },
      { event: 'second', data: 'two', id: '8' }
    ])
    expect(lastEventIds[0]).toBeUndefined()
    expect(lastEventIds[1]).toBe('7')
  })

  it('drops an event over 1 MiB and keeps the stream going', async () => {
    const port = await listen((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(`data: ${'x'.repeat(SERVICE_PROXY_MAX_BYTES + 10)}\n\n`)
      response.write('data: small\n\n')
    })
    const events: PluginServiceSseEvent[] = []
    const logs: string[] = []
    const stop = startPluginServiceEvents({
      endpoint: { port, token: 't' },
      path: '/events',
      onEvent: (event) => events.push(event),
      log: (message) => logs.push(message),
      reconnectDelaysMs: [60_000]
    })
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 5_000 })
    stop()
    expect(events[0]?.data).toBe('small')
    expect(logs.some((line) => line.includes('over 1 MiB'))).toBe(true)
  })

  it('discards a partial event when the connection drops', async () => {
    let connections = 0
    const port = await listen((_request, response) => {
      connections += 1
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (connections === 1) {
        response.end('event: torn\ndata: partial\n')
      } else {
        response.write('data: whole\n\n')
      }
    })
    const events: PluginServiceSseEvent[] = []
    const stop = startPluginServiceEvents({
      endpoint: { port, token: 't' },
      path: '/events',
      onEvent: (event) => events.push(event),
      log: () => undefined,
      reconnectDelaysMs: [10]
    })
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 5_000 })
    stop()
    expect(events).toEqual([{ event: 'message', data: 'whole' }])
  })
})
