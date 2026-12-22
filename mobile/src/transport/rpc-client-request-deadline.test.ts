import { describe, expect, it, vi } from 'vitest'
import { mockSockets } from '../test-support/mock-web-socket'
import {
  authenticate,
  connectAuthenticated,
  connectClient,
  sentRequests,
  trackOutcome,
  useMockSocketClock
} from './rpc-client-socket.test-fixture'

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))
vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

/** A client whose connection was cut, with the first redial still 500ms away. */
function connectThenCut() {
  const connection = connectAuthenticated()
  connection.socket.close()
  return connection
}

async function reconnect(): Promise<void> {
  await vi.advanceTimersByTimeAsync(500)
  authenticate(mockSockets[1]!)
  await vi.advanceTimersByTimeAsync(0)
}

describe('mobile rpc-client connect-wait replay', () => {
  useMockSocketClock()

  it('Given a cut connection When a send opts into failWhenDisconnected Then it rejects now and nothing replays after reconnect', async () => {
    const { client } = connectThenCut()
    const request = client.sendRequest(
      'terminal.send',
      { terminal: 't1', text: 'YZZY' },
      { failWhenDisconnected: true }
    )
    const outcome = trackOutcome(request)

    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(outcome()).toBe('Not connected: terminal.send')

      // The rejected keystroke must not ride the new socket.
      await reconnect()
      expect(sentRequests(mockSockets[1]!, 'terminal.send')).toEqual([])
    } finally {
      client.close()
      await request.catch(() => undefined)
    }
  })

  it('Given a cut connection When a caller does not opt in Then the send parks and is delivered on the next socket', async () => {
    const { client } = connectThenCut()
    // Parked requests replaying after reconnect is what motivates the opt-out.
    const request = client.sendRequest('terminal.send', { terminal: 't1', text: 'YZZY' })
    const outcome = trackOutcome(request)

    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(outcome()).toBe('pending')

      await reconnect()
      expect(sentRequests(mockSockets[1]!, 'terminal.send')).toHaveLength(1)
    } finally {
      client.close()
      await request.catch(() => undefined)
    }
  })
})

describe('mobile rpc-client request deadline', () => {
  useMockSocketClock()

  it.each([
    {
      // The first reconnect delay burns 500ms of the caller's 5s budget; restarting the
      // budget after connecting would still have 500ms to go.
      name: 'spends one deadline across connect-wait and request, not one each',
      method: 'terminal.send',
      params: { terminal: 't1', text: 'hi' },
      options: { timeoutMs: 5_000, budgetSpansConnect: true },
      pendingForMs: 4_499
    },
    {
      // Budgets sized against the request phase alone must not be eaten by the connect wait.
      name: 'leaves a caller that did not opt in on the post-connect clock',
      method: 'speech.dictation.finish',
      params: { dictationId: 'd1' },
      options: { timeoutMs: 5_000 },
      pendingForMs: 4_999
    }
  ])('$name', async ({ method, params, options, pendingForMs }) => {
    const { client } = connectThenCut()
    const request = client.sendRequest(method, params, options)
    const outcome = trackOutcome(request)

    try {
      await reconnect()
      await vi.advanceTimersByTimeAsync(pendingForMs)
      expect(outcome()).toBe('pending')

      await vi.advanceTimersByTimeAsync(1)
      expect(outcome()).toBe(`Request timed out: ${method}`)
    } finally {
      client.close()
      await request.catch(() => undefined)
    }
  })

  it('never floors a sub-second request timeout above what the caller asked for', async () => {
    const { client, socket } = connectClient()
    socket.open()

    // Under the 1s minimum: the floor clamps to 400ms rather than stretching it.
    const request = client.sendRequest(
      'terminal.send',
      { terminal: 't1', text: 'hi' },
      { timeoutMs: 400, budgetSpansConnect: true }
    )
    const outcome = trackOutcome(request)

    try {
      await vi.advanceTimersByTimeAsync(399)
      expect(outcome()).toBe('pending')
      await vi.advanceTimersByTimeAsync(1)
      expect(outcome()).toBe('Request timed out: terminal.send')
    } finally {
      client.close()
      await request.catch(() => undefined)
    }
  })
})
