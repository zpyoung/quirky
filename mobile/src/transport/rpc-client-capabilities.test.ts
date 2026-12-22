import { describe, expect, it, vi } from 'vitest'
import { MockWebSocket } from '../test-support/mock-web-socket'
import {
  authenticate,
  connectClient,
  receiveSealed,
  sentRequest,
  sentRequests,
  useMockSocketClock
} from './rpc-client-socket.test-fixture'

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))

/** Authenticates with a stream already queued, so its replay waits on the negotiation. */
function authenticateWithQueuedStream() {
  const { client, socket } = connectClient()
  client.subscribe('session.tabs.subscribe', { worktree: 'id:wt-1' }, () => {})
  authenticate(socket)
  const negotiation = sentRequest(socket, 'runtime.clientCapabilities.update')
  return { client, socket, negotiation }
}

async function expectStreamReplayed(socket: MockWebSocket): Promise<void> {
  await vi.waitFor(() => expect(sentRequests(socket, 'session.tabs.subscribe')).toHaveLength(1))
}

describe('mobile rpc-client capabilities', () => {
  useMockSocketClock()

  it('waits for mobile capability acknowledgement before replaying streams', async () => {
    const { client, socket, negotiation } = authenticateWithQueuedStream()

    expect(negotiation.params).toMatchObject({
      clientCapabilities: expect.arrayContaining([
        'agent-session.structured.v1',
        'agent-session.pending-send-result.v1',
        'agent-session.structured.claude.v1',
        'agent-session.shared-skill-catalog.v1',
        'agent-session.skill-use-item.v1',
        'agent-session.mention-item.v1',
        'avatar-verified-hold.v1'
      ])
    })
    expect(sentRequests(socket, 'session.tabs.subscribe')).toEqual([])

    receiveSealed(socket, {
      id: negotiation.id,
      ok: true,
      result: negotiation.params,
      _meta: { runtimeId: 'runtime-1' }
    })

    await expectStreamReplayed(socket)
    client.close()
  })

  it('replays streams when an older runtime rejects capability negotiation', async () => {
    const { client, socket, negotiation } = authenticateWithQueuedStream()

    receiveSealed(socket, {
      id: negotiation.id,
      ok: false,
      error: { code: 'method_not_found', message: 'Unknown method' },
      _meta: { runtimeId: 'runtime-1' }
    })

    await expectStreamReplayed(socket)
    expect(client.getState()).toBe('connected')
    client.close()
  })

  it('reaches connected when a slow host never answers capability negotiation', async () => {
    const { client, socket } = authenticateWithQueuedStream()

    // The deadline must not close the socket, or a link this slow only ever redials.
    await vi.advanceTimersByTimeAsync(5_001)

    expect(client.getState()).toBe('connected')
    await expectStreamReplayed(socket)
    expect(socket.readyState).toBe(MockWebSocket.OPEN)
    client.close()
  })
})
