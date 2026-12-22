import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockWebSocket } from '../test-support/mock-web-socket'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import {
  createStableLogicalRpcClient,
  isLogicalClientCutoverError,
  LogicalClientCutoverError
} from './stable-logical-rpc-client'
import {
  authenticate,
  connectClient,
  receiveUnauthorized,
  sentRequest,
  sentRequests,
  settledError,
  useMockSocketClock
} from './rpc-client-socket.test-fixture'

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))
vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

// close() alone reports nothing, as a wedged transport does; drop() is the close that arrives.
class SilentCloseSocket extends MockWebSocket {
  override emitCloseOnClose = false

  drop(): void {
    this.close()
    this.onclose?.()
  }
}

function connectSilentAuthenticated() {
  const { client, socket } = connectClient()
  authenticate(socket)
  return { client, socket: socket as SilentCloseSocket }
}

/** Sends a terminal keystroke and waits until its frame is on the wire. */
async function sendWritten(
  { client, socket }: ReturnType<typeof connectSilentAuthenticated>,
  options?: { timeoutMs: number }
) {
  const error = settledError(client.sendRequest('terminal.send', { terminal: 't' }, options))
  await Promise.resolve()
  expect(sentRequests(socket, 'terminal.send')).toHaveLength(1)
  return { error }
}

// Callers presenting send failures must be able to tell "the host never got the
// frame" from "the frame was written and only the response is missing" — the
// latter must not be reported to the user as a definite failure.
describe('mobile rpc-client delivery ambiguity marking', () => {
  useMockSocketClock()
  beforeEach(() => {
    Object.assign(globalThis, { WebSocket: SilentCloseSocket })
  })

  it.each([true, false])(
    'preserves physical delivery evidence at the cutover caller (sent=%s)',
    async (sent) => {
      const physical = sent ? connectSilentAuthenticated() : connectClient()
      const client = createStableLogicalRpcClient(physical.client, 'lan')
      const replacement = connectSilentAuthenticated()
      const requestError = client
        .sendRequest('worktree.create', { name: 'new' })
        .catch((error: unknown) => error)
      await Promise.resolve()
      expect(sentRequests(physical.socket, 'worktree.create')).toHaveLength(sent ? 1 : 0)

      await client.migrateTo(replacement.client, 'tailscale')

      const error = await requestError
      expect(isLogicalClientCutoverError(error)).toBe(true)
      expect(isRpcDeliveryUnknown(error)).toBe(sent)
      expect(error).toBeInstanceOf(LogicalClientCutoverError)
      expect(isRpcDeliveryUnknown(error instanceof Error ? error.cause : null)).toBe(sent)
      expect(sentRequests(replacement.socket, 'worktree.create')).toHaveLength(0)
      expect(sentRequests(physical.socket, 'worktree.create')).toHaveLength(sent ? 1 : 0)
      client.close()
    }
  )

  it('recognizes a cutover by class even when its message changes', () => {
    const error = new LogicalClientCutoverError()
    error.message = 'wrapped migration'
    expect(isLogicalClientCutoverError(error)).toBe(true)
  })

  it('recognizes a cutover message from another bundle copy', () => {
    expect(isLogicalClientCutoverError(new Error('RPC interrupted by connection migration'))).toBe(
      true
    )
    expect(isLogicalClientCutoverError(new Error('Client closed'))).toBe(false)
    expect(isLogicalClientCutoverError('RPC interrupted by connection migration')).toBe(false)
  })

  it('marks in-flight requests as delivery-unknown when the socket drops', async () => {
    const connection = connectSilentAuthenticated()
    const { error } = await sendWritten(connection)

    connection.socket.drop()

    await expect(error).resolves.toMatchObject({ message: 'Connection interrupted' })
    expect(isRpcDeliveryUnknown(await error)).toBe(true)
    connection.client.close()
  })

  it('marks an in-flight request when the client closes before its response arrives', async () => {
    const connection = connectSilentAuthenticated()
    const { error } = await sendWritten(connection)

    connection.client.close()

    await expect(error).resolves.toMatchObject({ message: 'Client closed' })
    expect(isRpcDeliveryUnknown(await error)).toBe(true)
  })

  it('marks timed-out requests as delivery-unknown', async () => {
    const connection = connectSilentAuthenticated()
    // Short override so it times out before the activity probe declares the socket dead.
    const { error } = await sendWritten(connection, { timeoutMs: 1_000 })

    await vi.advanceTimersByTimeAsync(1_000)

    await expect(error).resolves.toMatchObject({ message: 'Request timed out: terminal.send' })
    expect(isRpcDeliveryUnknown(await error)).toBe(true)
    connection.client.close()
  })

  it('marks a written request unknown when another request triggers auth recovery', async () => {
    const { client, socket } = connectSilentAuthenticated()
    const sendError = settledError(client.sendRequest('terminal.send', { terminal: 't' }))
    const authProbe = client.sendRequest('status.get')
    await Promise.resolve()

    receiveUnauthorized(socket, sentRequest(socket, 'status.get').id)
    await expect(authProbe).resolves.toMatchObject({ ok: false, error: { code: 'unauthorized' } })

    expect(isRpcDeliveryUnknown(await sendError)).toBe(true)
    client.close()
  })

  it('does not mark requests whose frame never reached the wire', async () => {
    const { client, socket } = connectSilentAuthenticated()
    // Simulate RN dropping onclose: the socket is dead but state is still 'connected'.
    socket.readyState = MockWebSocket.CLOSED

    const error = await settledError(client.sendRequest('terminal.send', { terminal: 't' }))
    expect(error).toMatchObject({ message: 'Connection interrupted' })
    expect(isRpcDeliveryUnknown(error)).toBe(false)
    client.close()
  })
})
