import { describe, expect, it, vi } from 'vitest'
import { mockSockets, MockWebSocket } from '../test-support/mock-web-socket'
import {
  authenticate,
  connectAuthenticated,
  connectClient,
  flushMicrotasks,
  latestSocket,
  receiveStreaming,
  receiveUnauthorized,
  rejectHandshake,
  sendReady,
  sentRequest,
  sentRequests,
  terminalOutput,
  useMockSocketClock
} from './rpc-client-socket.test-fixture'

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))
vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

// A desktop with a regenerated keypair can't send a decryptable e2ee_error: the phone only sees this.
const close4001 = (socket: MockWebSocket) => socket.serverClose(4001, 'Unauthorized')

/** Opens each dial and refuses its handshake; failed handshakes grow the backoff past 500ms. */
async function failHandshakes(refusals: ((socket: MockWebSocket) => void)[], gapMs = 1_000) {
  for (const [index, refuse] of refusals.entries()) {
    if (index > 0) {
      await vi.advanceTimersByTimeAsync(gapMs)
    }
    const socket = latestSocket()
    socket.open()
    sendReady(socket)
    refuse(socket)
  }
}

describe('unauthorized close-code mapping (silent 4001)', () => {
  useMockSocketClock()

  it('counts a bare 4001 close against the auth retry budget and latches auth-failed', async () => {
    const { client } = connectClient()

    await failHandshakes([close4001, close4001, close4001])

    expect(client.getState()).toBe('auth-failed')
    expect(mockSockets).toHaveLength(3)
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(mockSockets).toHaveLength(3)

    client.close()
  })

  it('recovers when a 4001 close was transient and the next handshake succeeds', async () => {
    const { client } = connectClient()
    await failHandshakes([close4001])
    expect(client.getState()).toBe('reconnecting')

    await vi.advanceTimersByTimeAsync(500)
    authenticate(latestSocket())
    expect(client.getState()).toBe('connected')

    client.close()
  })

  it('shares one budget between decrypted e2ee_error rejections and 4001 closes', async () => {
    const { client } = connectClient()

    await failHandshakes([rejectHandshake, rejectHandshake, close4001])

    expect(client.getState()).toBe('auth-failed')

    client.close()
  })

  it('keeps the generic reconnect loop for non-4001 closes', async () => {
    const { client } = connectClient()
    const drop = (socket: MockWebSocket) => socket.serverClose(1006)

    await failHandshakes([drop, drop, drop, drop, drop], 60_000)

    expect(client.getState()).toBe('reconnecting')

    client.close()
  })
})

describe('auth rejection retry', () => {
  useMockSocketClock()

  it('retries the handshake on a transient e2ee_error instead of latching auth-failed', async () => {
    const { client } = connectClient()

    await failHandshakes([rejectHandshake])
    expect(client.getState()).toBe('reconnecting')

    await vi.advanceTimersByTimeAsync(500)
    authenticate(latestSocket())
    expect(client.getState()).toBe('connected')

    client.close()
  })

  it('latches auth-failed once the retry budget is exhausted', async () => {
    const { client } = connectClient()

    await failHandshakes([rejectHandshake, rejectHandshake, rejectHandshake])

    expect(client.getState()).toBe('auth-failed')

    client.close()
  })

  it('resets the budget after a successful connect between rejections', async () => {
    const { client } = connectClient()

    await failHandshakes([rejectHandshake, rejectHandshake])
    await vi.advanceTimersByTimeAsync(1_000)
    authenticate(latestSocket())
    expect(client.getState()).toBe('connected')

    // A later mid-session rejection gets the full budget again.
    const live = latestSocket()
    const request = client.sendRequest('status.get').catch(() => undefined)
    await Promise.resolve()
    receiveUnauthorized(live, sentRequest(live, 'status.get').id)
    await request
    expect(client.getState()).toBe('reconnecting')

    client.close()
  })

  it('re-subscribes active streams after auth retry without routing stale stream ids', async () => {
    const { client, socket: first } = connectAuthenticated()
    const terminalEvents: unknown[] = []
    client.subscribe('terminal.subscribe', { terminal: 'term-1' }, (event) => {
      terminalEvents.push(event)
    })
    const initialSubscribe = sentRequest(first, 'terminal.subscribe')
    receiveStreaming(first, initialSubscribe.id, { type: 'subscribed', streamId: 76 })

    const request = client.sendRequest('status.get').catch(() => undefined)
    await Promise.resolve()
    receiveUnauthorized(first, sentRequest(first, 'status.get').id)
    await request

    await vi.advanceTimersByTimeAsync(500)
    const second = latestSocket()
    authenticate(second)
    expect(sentRequests(second, 'terminal.subscribe')).toHaveLength(1)
    const resumed = sentRequest(second, 'terminal.subscribe')
    receiveStreaming(second, resumed.id, { type: 'subscribed', streamId: 77 })
    second.receive(terminalOutput(77, 'after-reconnect'))
    second.receive(terminalOutput(76, 'stale-before-reconnect'))
    await flushMicrotasks()

    expect(terminalEvents).toContainEqual({ type: 'data', streamId: 77, chunk: 'after-reconnect' })
    expect(terminalEvents).not.toContainEqual({
      type: 'data',
      streamId: 76,
      chunk: 'stale-before-reconnect'
    })
    client.close()
  })
})
