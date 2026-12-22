import { describe, expect, it, vi } from 'vitest'
import { MockWebSocket } from '../test-support/mock-web-socket'
import {
  authenticate,
  connectAuthenticated,
  latestSocket,
  receiveStreaming,
  sentRequest,
  sentRequests,
  useMockSocketClock
} from './rpc-client-socket.test-fixture'

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))
vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

function subscribeEvents(listener: () => void = () => {}) {
  const { client, socket } = connectAuthenticated()
  const unsubscribe = client.subscribe('runtime.clientEvents.subscribe', null, listener)
  const request = sentRequest(socket, 'runtime.clientEvents.subscribe')
  return { client, socket, unsubscribe, request }
}

function emitReady(socket: MockWebSocket, requestId: string, subscriptionId: string): void {
  receiveStreaming(socket, requestId, { type: 'ready', subscriptionId })
}

function expectReleased(socket: MockWebSocket, subscriptionId: string): void {
  expect(sentRequests(socket, 'runtime.clientEvents.unsubscribe')).toEqual([
    expect.objectContaining({ params: { subscriptionId } })
  ])
}

describe('runtime client-event stream disposal', () => {
  useMockSocketClock()

  it('unsubscribes a stream disposed after ready', () => {
    const { client, socket, unsubscribe, request } = subscribeEvents()
    emitReady(socket, request.id, 'runtime-events:test')

    unsubscribe()

    expectReleased(socket, 'runtime-events:test')
    client.close()
  })

  it('keeps a tombstone and unsubscribes a stream disposed before ready', () => {
    const listener = vi.fn()
    const { client, socket, unsubscribe, request } = subscribeEvents(listener)

    unsubscribe()
    emitReady(socket, request.id, 'runtime-events:late')

    expect(listener).not.toHaveBeenCalled()
    expectReleased(socket, 'runtime-events:late')
    client.close()
  })

  it('releases the replayed registration on the new socket when disposed before its ready', async () => {
    const { client, socket: first, unsubscribe, request } = subscribeEvents()
    emitReady(first, request.id, 'runtime-events:first-socket')

    first.close()
    await vi.advanceTimersByTimeAsync(500)
    const second = latestSocket()
    expect(second).not.toBe(first)
    authenticate(second)
    expect(sentRequests(second, 'runtime.clientEvents.subscribe')).toEqual([
      expect.objectContaining({ id: request.id })
    ])

    unsubscribe()
    emitReady(second, request.id, 'runtime-events:second-socket')

    expectReleased(second, 'runtime-events:second-socket')
    client.close()
  })
})
