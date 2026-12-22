// RN can swallow onclose for a wedged iOS transport, so the client synthesizes the close.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockSockets, MockWebSocket } from '../test-support/mock-web-socket'
import {
  authenticate,
  connectClient,
  latestSocket,
  sendReady,
  useMockSocketClock
} from './rpc-client-socket.test-fixture'

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))
vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

// close() never fires onclose; serverClose() is the event the native layer coughs up later.
class WedgedSocket extends MockWebSocket {
  override emitCloseOnClose = false
}

const deliver4001 = (socket: MockWebSocket) => socket.serverClose(4001, 'Unauthorized')

describe('synthesized close diagnostics', () => {
  let logSpy: ReturnType<typeof vi.spyOn>

  useMockSocketClock()
  beforeEach(() => {
    Object.assign(globalThis, { WebSocket: WedgedSocket })
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => logSpy.mockRestore())

  function logged(event: string) {
    return logSpy.mock.calls
      .filter((call: unknown[]) => call[0] === event)
      .map((call: unknown[]) => call[1] as Record<string, unknown>)
  }

  it('records the close clock when a handshake timeout synthesizes the close', async () => {
    const { client } = connectClient()
    latestSocket().open()

    // 5s handshake budget elapses with no e2ee_ready — the client closes and synthesizes onclose.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(client.getState()).toBe('reconnecting')

    // 500ms is the first reconnect delay; the redial log must date the close it just made.
    await vi.advanceTimersByTimeAsync(500)
    expect(mockSockets).toHaveLength(2)

    const redial = logged('[net] openConnection')[1]
    expect(redial?.msSinceLastClose).toBe(500)

    client.close()
  })

  it('keeps the replacement socket clock when the swallowed close arrives late', async () => {
    const { client } = connectClient()
    const wedged = latestSocket()
    wedged.open()

    await vi.advanceTimersByTimeAsync(100)
    sendReady(wedged)
    await vi.advanceTimersByTimeAsync(4_900)
    await vi.advanceTimersByTimeAsync(500)
    expect(mockSockets).toHaveLength(2)
    const replacement = latestSocket()
    authenticate(replacement)

    // The native layer finally reports the dead socket's close, 200ms into the replacement's life.
    await vi.advanceTimersByTimeAsync(200)
    wedged.serverClose(1006)
    expect(logged('[net] ws.onclose').at(-1)).toMatchObject({
      constructToCloseMs: 5_700,
      aliveMs: null,
      inboundIdleMs: 5_600
    })

    // The replacement's own close must still be able to date itself against its open.
    await vi.advanceTimersByTimeAsync(300)
    latestSocket().serverClose(1006)
    expect(logged('[net] ws.onclose').at(-1)).toMatchObject({
      constructToCloseMs: 500,
      aliveMs: 500,
      inboundIdleMs: 500
    })

    client.close()
  })

  it('still latches auth-failed when a real 4001 lands after a synthesized close', async () => {
    const { client } = connectClient()
    const wedged = latestSocket()
    wedged.open()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(client.getState()).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(500)
    const replacement = latestSocket()

    // The rejection counts, but stale cleanup must not disturb the replacement or its timer path.
    deliver4001(wedged)
    expect(latestSocket()).toBe(replacement)
    expect(replacement.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(mockSockets).toHaveLength(2)
    expect(latestSocket()).toBe(replacement)
    expect(client.getState()).toBe('connecting')

    for (let rejection = 0; rejection < 2; rejection += 1) {
      const socket = latestSocket()
      socket.open()
      sendReady(socket)
      deliver4001(socket)
      if (rejection === 0) {
        await vi.advanceTimersByTimeAsync(2_500)
      }
    }

    expect(client.getState()).toBe('auth-failed')
    expect(mockSockets).toHaveLength(3)

    // A latched client must stay latched and stop redialling.
    const dialCount = mockSockets.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(mockSockets).toHaveLength(dialCount)
    expect(client.getState()).toBe('auth-failed')

    client.close()
  })

  it('ignores a stale 4001 after the replacement authenticates', async () => {
    const { client } = connectClient()
    const wedged = latestSocket()
    wedged.open()
    await vi.advanceTimersByTimeAsync(5_500)

    const replacement = latestSocket()
    authenticate(replacement)
    expect(client.getState()).toBe('connected')

    deliver4001(wedged)
    expect(client.getState()).toBe('connected')
    expect(replacement.close).not.toHaveBeenCalled()

    for (let rejection = 0; rejection < 2; rejection += 1) {
      const socket = latestSocket()
      deliver4001(socket)
      expect(client.getState()).toBe('reconnecting')
      await vi.advanceTimersByTimeAsync(rejection === 0 ? 500 : 1_000)
      latestSocket().open()
      sendReady(latestSocket())
    }

    latestSocket().serverClose(4001, 'Unauthorized')
    expect(client.getState()).toBe('auth-failed')

    client.close()
  })
})
