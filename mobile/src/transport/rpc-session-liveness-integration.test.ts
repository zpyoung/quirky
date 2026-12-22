import { describe, expect, it, vi } from 'vitest'
import { mockSockets, MockWebSocket } from '../test-support/mock-web-socket'
import {
  authenticate,
  connectAuthenticated,
  connectClient,
  receiveUnauthorized,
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

/** Makes every later write throw, or only the writes for one method. */
function failSends(socket: MockWebSocket, method?: string): void {
  const send = socket.send.bind(socket)
  vi.spyOn(socket, 'send').mockImplementation((payload) => {
    if (!method || String(payload).includes(`"method":"${method}"`)) {
      throw new Error('socket send failed')
    }
    send(payload)
  })
}

describe('physical session liveness', () => {
  useMockSocketClock()

  it('recovers when the initial handshake write races socket teardown', () => {
    const { client, socket } = connectClient()
    failSends(socket)

    try {
      expect(() => authenticate(socket)).not.toThrow()
      expect(socket.close).toHaveBeenCalledOnce()
      expect(client.getState()).toBe('reconnecting')
    } finally {
      client.close()
    }
  })

  it('tolerates the first fair silent foreground-probe window', async () => {
    const { client, socket } = connectAuthenticated()

    try {
      client.notifyForeground()
      await vi.advanceTimersByTimeAsync(8_000)

      expect(socket.close).not.toHaveBeenCalled()
      expect(client.getState()).toBe('connected')
    } finally {
      client.close()
    }
  })

  it('counts authenticated terminal binary output as liveness', async () => {
    const { client, socket } = connectAuthenticated()
    client.notifyForeground()
    socket.receive(terminalOutput(42, 'hello'))
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(8_000)

    expect(socket.close).not.toHaveBeenCalled()
    expect(client.getState()).toBe('connected')
    client.close()
  })

  it('turns a probe write exception into session recovery', () => {
    const { client, socket } = connectAuthenticated()
    failSends(socket)

    try {
      expect(() => client.notifyForeground()).not.toThrow()
      expect(socket.close).toHaveBeenCalledOnce()
      expect(client.getState()).toBe('reconnecting')
    } finally {
      client.close()
    }
  })

  it('retains every queued stream when replay write fails', async () => {
    const { client, socket: first } = connectClient()
    const disposeFirst = client.subscribe('terminal.subscribe', { terminal: 'term-1' }, vi.fn())
    const disposeSecond = client.subscribe('terminal.subscribe', { terminal: 'term-2' }, vi.fn())
    failSends(first, 'terminal.subscribe')

    authenticate(first)
    expect(client.getState()).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(500)

    const replacement = mockSockets[1]!
    authenticate(replacement)
    expect(sentRequests(replacement, 'terminal.subscribe')).toHaveLength(2)

    disposeFirst()
    disposeSecond()
    client.close()
  })

  it('does not let probe replies consume the authentication retry budget', () => {
    const { client, socket } = connectAuthenticated()

    for (let index = 0; index < 3; index++) {
      client.notifyForeground()
      receiveUnauthorized(socket, sentRequests(socket, 'status.get').at(-1)!.id)
    }

    expect(client.getState()).toBe('connected')
    expect(mockSockets).toHaveLength(1)
    client.close()
  })
})
