import { describe, expect, it, vi } from 'vitest'
import { mockSockets, MockWebSocket } from '../test-support/mock-web-socket'
import {
  authenticate,
  connectAuthenticated,
  connectClient,
  flushMicrotasks,
  latestSocket,
  receiveSealed,
  receiveStreaming,
  sentRequest,
  sentRequests,
  settledError,
  terminalOutput,
  trackOutcome,
  useMockSocketClock
} from './rpc-client-socket.test-fixture'

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))
vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

type Client = ReturnType<typeof connectClient>['client']

function encodeBrowserFrame(): Uint8Array {
  const metadata = new TextEncoder().encode(JSON.stringify({ deviceWidth: 800, deviceHeight: 600 }))
  const image = new Uint8Array([1, 2, 3, 4])
  const out = new Uint8Array(16 + metadata.byteLength + image.byteLength)
  const view = new DataView(out.buffer)
  view.setUint8(0, 0x62)
  view.setUint8(1, 1)
  view.setUint8(2, 1)
  view.setUint8(3, 1)
  view.setUint32(4, 7, true)
  view.setUint32(8, metadata.byteLength, true)
  view.setUint32(12, 0, true)
  out.set(metadata, 16)
  out.set(image, 16 + metadata.byteLength)
  return out
}

/** Subscribes a screencast and returns what reached its two listeners and the request sent. */
function subscribeScreencast(client: Client, socket: MockWebSocket, page = 'page-1') {
  const events: unknown[] = []
  const frames: unknown[] = []
  const unsubscribe = client.subscribe(
    'browser.screencast',
    { worktree: 'id:wt-1', page },
    (event) => events.push(event),
    { onBinaryFrame: (frame) => frames.push(frame) }
  )
  const request = sentRequests(socket, 'browser.screencast').at(-1)!
  return { events, frames, unsubscribe, request }
}

function screencastReady(socket: MockWebSocket, id: string, subscriptionId: string): void {
  receiveStreaming(socket, id, { type: 'ready', subscriptionId })
}

async function receiveBrowserFrame(socket: MockWebSocket): Promise<void> {
  socket.receive(encodeBrowserFrame())
  await flushMicrotasks()
}

function expectScreencastUnsubscribed(socket: MockWebSocket, subscriptionId: string): void {
  expect(sentRequests(socket, 'browser.screencast.unsubscribe')).toContainEqual(
    expect.objectContaining({ params: { subscriptionId } })
  )
}

describe('mobile rpc-client connection timeout', () => {
  useMockSocketClock()

  it('closes a socket that never opens so reconnect can run', () => {
    const states: string[] = []
    const { client, socket } = connectClient((state) => states.push(state))

    expect(client.getState()).toBe('connecting')
    expect(mockSockets).toHaveLength(1)
    socket.emitCloseOnClose = false

    vi.advanceTimersByTime(12_000)

    expect(socket.close).toHaveBeenCalledTimes(1)
    expect(client.getState()).toBe('reconnecting')
    expect(states).toContain('reconnecting')

    client.close()
  })

  it('ignores stale socket opens after reconnect swaps in a new socket', () => {
    const { client, socket: firstSocket } = connectClient()
    firstSocket.emitCloseOnClose = false

    vi.advanceTimersByTime(12_000)
    vi.advanceTimersByTime(500)

    const secondSocket = mockSockets[1]!
    expect(client.getState()).toBe('connecting')

    firstSocket.open()

    expect(client.getState()).toBe('connecting')
    expect(secondSocket.sent).toEqual([])

    vi.advanceTimersByTime(12_000)

    expect(secondSocket.close).toHaveBeenCalledTimes(1)

    client.close()
  })

  it('clears the open timeout once the socket opens and authenticates', () => {
    const { client, socket } = connectAuthenticated()

    expect(client.getState()).toBe('connected')

    vi.advanceTimersByTime(12_000)

    expect(socket.close).not.toHaveBeenCalled()
    expect(client.getState()).toBe('connected')

    client.close()
  })

  it('sends session tabs unsubscribe when a session tab stream is disposed', () => {
    const { client, socket } = connectAuthenticated()

    const unsubscribe = client.subscribe(
      'session.tabs.subscribe',
      { worktree: 'id:wt-1' },
      () => {}
    )
    const request = sentRequest(socket, 'session.tabs.subscribe')
    receiveStreaming(socket, request.id, { type: 'snapshot', worktree: 'id:wt-1', tabs: [] })
    unsubscribe()

    expect(sentRequests(socket, 'session.tabs.unsubscribe')).toEqual([
      expect.objectContaining({ params: { worktree: 'id:wt-1', subscriptionId: request.id } })
    ])

    client.close()
  })

  it('does not resend a stream subscribed from the connected-state listener', () => {
    const { client, socket } = connectClient((state) => {
      if (state === 'connected') {
        client.subscribe('notifications.subscribe', {}, () => {})
      }
    })

    authenticate(socket)

    expect(sentRequests(socket, 'notifications.subscribe')).toHaveLength(1)

    client.close()
  })

  it('routes browser screencast binary frames to the browser subscriber', async () => {
    const { client, socket } = connectAuthenticated()
    const { frames, unsubscribe, request } = subscribeScreencast(client, socket)
    screencastReady(socket, request.id, 'browser-screencast:page-1:test')

    client.notifyForeground()
    await receiveBrowserFrame(socket)
    await vi.advanceTimersByTimeAsync(8_000)

    expect(frames).toHaveLength(1)
    expect(socket.close).not.toHaveBeenCalled()
    expect(frames[0]).toMatchObject({
      seq: 7,
      format: 'jpeg',
      metadata: { deviceWidth: 800, deviceHeight: 600 }
    })

    unsubscribe()
    client.close()
  })

  it('sends browser screencast unsubscribe after ready even when disposed early', () => {
    const { client, socket } = connectAuthenticated()
    const { unsubscribe, request } = subscribeScreencast(client, socket)

    unsubscribe()
    screencastReady(socket, request.id, 'browser-screencast:page-1:test')

    expectScreencastUnsubscribed(socket, 'browser-screencast:page-1:test')
    client.close()
  })

  it('reports rejected browser screencast subscribes and drops the stale frame sink', async () => {
    const { client, socket } = connectAuthenticated()
    const { events, frames, request } = subscribeScreencast(client, socket)

    receiveSealed(socket, {
      id: request.id,
      ok: false,
      error: { code: 'forbidden', message: 'not allowed' },
      _meta: { runtimeId: 'r1' }
    })
    await receiveBrowserFrame(socket)

    expect(events).toEqual([
      {
        type: 'error',
        message: 'not allowed',
        error: { code: 'forbidden', message: 'not allowed' }
      }
    ])
    expect(frames).toHaveLength(0)

    client.close()
  })

  it('deletes queued browser screencast subscribes when disposed before connect', () => {
    const { client, socket } = connectClient()

    const unsubscribe = client.subscribe(
      'browser.screencast',
      { worktree: 'id:wt-1', page: 'page-1' },
      () => {},
      { onBinaryFrame: () => {} }
    )
    unsubscribe()
    authenticate(socket)

    expect(sentRequests(socket, 'browser.screencast')).toHaveLength(0)

    client.close()
  })

  it('replaces duplicate browser screencast subscribers and unsubscribes the old stream', () => {
    const { client, socket } = connectAuthenticated()
    const first = subscribeScreencast(client, socket)
    screencastReady(socket, first.request.id, 'browser-screencast:page-1:first')

    subscribeScreencast(client, socket, 'page-2')

    expect(sentRequests(socket, 'browser.screencast')).toHaveLength(2)
    expectScreencastUnsubscribed(socket, 'browser-screencast:page-1:first')

    client.close()
  })

  it('drops old browser frames while a replacement stream is waiting for ready', async () => {
    const { client, socket } = connectAuthenticated()
    const first = subscribeScreencast(client, socket)
    screencastReady(socket, first.request.id, 'browser-screencast:page-1:first')

    const second = subscribeScreencast(client, socket, 'page-2')
    await receiveBrowserFrame(socket)
    screencastReady(socket, second.request.id, 'browser-screencast:page-2:second')
    await receiveBrowserFrame(socket)

    expect(first.frames).toHaveLength(0)
    expect(second.frames).toHaveLength(1)

    client.close()
  })

  it('still routes terminal binary frames after browser demux is enabled', async () => {
    const { client, socket } = connectAuthenticated()
    const events: unknown[] = []

    client.subscribe('terminal.subscribe', { terminal: 'term-1' }, (event) => events.push(event))
    const request = sentRequest(socket, 'terminal.subscribe')
    receiveStreaming(socket, request.id, { type: 'subscribed', streamId: 42 })
    socket.receive(terminalOutput(42, 'hello'))
    await flushMicrotasks()

    expect(events).toContainEqual({ type: 'data', streamId: 42, chunk: 'hello' })

    client.close()
  })

  it('replays terminal subscribe with the latest viewport after reconnect', () => {
    const { client, socket: firstSocket } = connectAuthenticated()

    client.subscribe(
      'terminal.subscribe',
      {
        terminal: 'term-1',
        client: { id: 'phone-1', type: 'mobile' },
        viewport: { cols: 45, rows: 20 }
      },
      () => {}
    )
    expect(sentRequest(firstSocket, 'terminal.subscribe').params).toMatchObject({
      viewport: { cols: 45, rows: 20 }
    })

    client.updateTerminalSubscriptionViewport('term-1', { cols: 60, rows: 24 })
    firstSocket.close()
    vi.advanceTimersByTime(500)
    const secondSocket = mockSockets[1]!
    authenticate(secondSocket)

    expect(sentRequest(secondSocket, 'terminal.subscribe').params).toMatchObject({
      viewport: { cols: 60, rows: 24 }
    })

    client.close()
  })

  it.each([
    ['honors per-request timeout overrides', false, 'Request timed out: speech.dictation.finish'],
    [
      'applies per-request timeout overrides while waiting for reconnect',
      true,
      'Timed out while connecting to the remote Quirky runtime.'
    ]
  ])('%s', async (_name, disconnected, message) => {
    const { client, socket } = connectAuthenticated()
    if (disconnected) {
      socket.close()
    }

    const request = client.sendRequest(
      'speech.dictation.finish',
      { dictationId: 'd1' },
      { timeoutMs: 123 }
    )
    const outcome = trackOutcome(request)

    try {
      await vi.advanceTimersByTimeAsync(122)
      await Promise.resolve()
      expect(outcome()).toBe('pending')

      await vi.advanceTimersByTimeAsync(1)
      await Promise.resolve()
      expect(outcome()).toBe(message)
    } finally {
      client.close()
      await request.catch(() => undefined)
    }
  })

  // notifyForeground is the recovery hook the provider invokes on AppState 'active'.
  describe('foreground recovery', () => {
    // 12 fast attempts cost 360.5s of backoff plus 13 × 12s connect timeouts ≈ 516.5s, so 520s
    // lands just past the give-up cap with the first trickle timer armed.
    const PAST_GIVE_UP_CAP_MS = 520_000

    it('keeps trickle-retrying after the give-up cap instead of parking', async () => {
      const { client, socket } = connectAuthenticated()
      socket.close()

      await vi.advanceTimersByTimeAsync(PAST_GIVE_UP_CAP_MS)
      expect(client.getState()).toBe('reconnecting')
      expect(client.getReconnectAttempt()).toBeGreaterThanOrEqual(12)

      // A wedged VPN produces no revival nudge: the loop must keep dialing on its 90s trickle.
      const socketsBefore = mockSockets.length
      await vi.advanceTimersByTimeAsync(102_000)
      expect(mockSockets.length).toBeGreaterThan(socketsBefore)

      // 75s lands inside the next dial's 12s connect window.
      await vi.advanceTimersByTimeAsync(75_000)
      authenticate(latestSocket())
      expect(client.getState()).toBe('connected')
      expect(client.getReconnectAttempt()).toBe(0)

      client.close()
    })

    it('restarts a backed-off reconnect loop on foreground without waiting out the trickle', async () => {
      const { client, socket } = connectAuthenticated()
      socket.close()
      await vi.advanceTimersByTimeAsync(PAST_GIVE_UP_CAP_MS)
      expect(client.getReconnectAttempt()).toBe(12)

      const socketsBefore = mockSockets.length
      client.notifyForeground()

      expect(mockSockets.length).toBe(socketsBefore + 1)
      expect(client.getReconnectAttempt()).toBe(0)
      authenticate(latestSocket())
      expect(client.getState()).toBe('connected')

      client.close()
    })

    it('fast-forwards a pending backoff timer on foreground', async () => {
      const { client, socket } = connectAuthenticated()
      socket.close()
      expect(client.getState()).toBe('reconnecting')

      const socketsBefore = mockSockets.length
      client.notifyForeground()

      expect(mockSockets.length).toBe(socketsBefore + 1)
      authenticate(latestSocket())
      expect(client.getState()).toBe('connected')

      // The cleared backoff timer must not fire a duplicate attempt.
      await vi.advanceTimersByTimeAsync(1_000)
      expect(mockSockets.length).toBe(socketsBefore + 1)

      client.close()
    })

    it('reaps a half-open socket after three fair foreground probe windows', async () => {
      const { client, socket } = connectAuthenticated()

      // Half-open: readyState stays OPEN but the server never answers.
      client.notifyForeground()
      expect(sentRequests(socket, 'status.get')).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(24_000)
      expect(socket.close).toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(500)
      authenticate(latestSocket())
      expect(client.getState()).toBe('connected')

      client.close()
    })

    it('reconnects when the half-open socket omits its close callback', async () => {
      const { client, socket } = connectAuthenticated()
      socket.emitCloseOnClose = false

      client.notifyForeground()
      await vi.advanceTimersByTimeAsync(24_000)

      expect(socket.close).toHaveBeenCalledTimes(1)
      socket.onclose?.()
      expect(client.getState()).toBe('reconnecting')

      await vi.advanceTimersByTimeAsync(500)
      expect(mockSockets).toHaveLength(2)
      authenticate(mockSockets[1]!)
      expect(client.getState()).toBe('connected')
      expect(client.getReconnectAttempt()).toBe(0)

      await vi.advanceTimersByTimeAsync(1_000)
      expect(mockSockets).toHaveLength(2)

      client.close()
    })

    it('coalesces repeated foreground probes while one probe is pending', async () => {
      const { client, socket } = connectAuthenticated()
      client.notifyForeground()
      client.notifyForeground()
      client.notifyForeground()
      expect(sentRequests(socket, 'status.get')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(24_000)
      expect(sentRequests(socket, 'status.get')).toHaveLength(3)
      expect(socket.close).toHaveBeenCalledTimes(1)
      expect(client.getState()).toBe('reconnecting')

      await vi.advanceTimersByTimeAsync(500)
      expect(mockSockets).toHaveLength(2)
      client.close()
    })

    it('keeps a healthy connection when the foreground probe is answered', async () => {
      const { client, socket } = connectAuthenticated()

      client.notifyForeground()
      const probe = sentRequest(socket, 'status.get')
      receiveSealed(socket, { id: probe.id, ok: true, result: {} })

      await vi.advanceTimersByTimeAsync(10_000)
      expect(socket.close).not.toHaveBeenCalled()
      expect(client.getState()).toBe('connected')

      client.close()
    })

    /** Sends another RPC while the probe is pending and returns it with its wire id. */
    async function pollDuringProbe(client: Client, socket: MockWebSocket) {
      client.notifyForeground()
      expect(sentRequests(socket, 'status.get')).toHaveLength(1)

      const poll = client.sendRequest('speech.models.list')
      await Promise.resolve()
      return { poll, id: sentRequest(socket, 'speech.models.list').id }
    }

    it('keeps a healthy connection when another response arrives while the probe is pending', async () => {
      const { client, socket } = connectAuthenticated()
      const { poll, id } = await pollDuringProbe(client, socket)
      receiveSealed(socket, {
        id,
        ok: true,
        result: { enabled: false, selectedModelId: '', dictationMode: 'toggle', models: [] }
      })
      await expect(poll).resolves.toMatchObject({ ok: true })

      await vi.advanceTimersByTimeAsync(8_000)
      expect(socket.close).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(12_000)
      expect(sentRequests(socket, 'status.get')).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(7_999)
      expect(socket.close).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(socket.close).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(16_000)
      expect(socket.close).toHaveBeenCalled()
      expect(client.getState()).toBe('reconnecting')

      client.close()
    })

    it('keeps a healthy connection when a non-auth RPC failure arrives while the probe is pending', async () => {
      const { client, socket } = connectAuthenticated()
      const { poll, id } = await pollDuringProbe(client, socket)
      receiveSealed(socket, {
        id,
        ok: false,
        error: { code: 'download_failed', message: 'model download failed' }
      })
      await expect(poll).resolves.toMatchObject({ ok: false, error: { code: 'download_failed' } })

      await vi.advanceTimersByTimeAsync(8_000)
      expect(socket.close).not.toHaveBeenCalled()
      expect(client.getState()).toBe('connected')

      client.close()
    })

    it('keeps a healthy connection when a binary stream frame arrives while the probe is pending', async () => {
      const { client, socket } = connectAuthenticated()
      const events: unknown[] = []

      client.subscribe('terminal.subscribe', { terminal: 'term-1' }, (event) => {
        events.push(event)
      })
      const subscribe = sentRequest(socket, 'terminal.subscribe')
      receiveStreaming(socket, subscribe.id, { type: 'subscribed', streamId: 42 })

      client.notifyForeground()
      socket.receive(terminalOutput(42, 'still alive'))
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(8_000)

      expect(events).toContainEqual({ type: 'data', streamId: 42, chunk: 'still alive' })
      expect(socket.close).not.toHaveBeenCalled()
      expect(client.getState()).toBe('connected')

      client.close()
    })

    it('counts authenticated unknown payloads before semantic decoding', async () => {
      const { client, socket } = connectAuthenticated()

      client.notifyForeground()
      socket.receive('encrypted:{"unexpected":true}')
      socket.receive('encrypted:{"id":"rpc-incomplete","ok":true}')
      socket.receive(new Uint8Array([0xff, 0x00, 0x01]))

      await vi.advanceTimersByTimeAsync(8_000)
      expect(socket.close).not.toHaveBeenCalled()
      expect(client.getState()).toBe('connected')

      client.close()
    })

    it('does not count undecryptable payloads as probe activity', async () => {
      const { client, socket } = connectAuthenticated()

      client.notifyForeground()
      socket.receive('undecryptable')

      await vi.advanceTimersByTimeAsync(24_000)
      expect(socket.close).toHaveBeenCalled()

      client.close()
    })

    it('is a no-op after the client is closed', () => {
      const { client } = connectAuthenticated()
      client.close()

      const socketsBefore = mockSockets.length
      client.notifyForeground()
      expect(mockSockets.length).toBe(socketsBefore)
      expect(client.getState()).toBe('disconnected')
    })
  })

  it('rejects requests waiting for reconnect after the retry cap', async () => {
    const { client, socket } = connectAuthenticated()
    socket.close()

    const waitingRequestError = settledError(client.sendRequest('status.get'))
    await vi.advanceTimersByTimeAsync(520_000)

    expect(client.getState()).toBe('reconnecting')
    expect(client.getReconnectAttempt()).toBe(12)
    await expect(waitingRequestError).resolves.toMatchObject({
      message: 'Connection retry limit reached'
    })
    await expect(client.sendRequest('status.get')).rejects.toThrow('Connection retry limit reached')

    client.close()
  })
})
