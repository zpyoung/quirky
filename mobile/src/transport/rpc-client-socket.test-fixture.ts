import { afterEach, beforeEach, vi } from 'vitest'
import { installMockWebSocket, mockSockets, MockWebSocket } from '../test-support/mock-web-socket'
import { connect } from './rpc-client'
import { encodeTerminalStreamFrame, TerminalStreamOpcode } from './terminal-stream-protocol'

export type SentRpcRequest = { id: string; method: string; params?: unknown }

/** Fake timers and a hand-driven global socket for each test in the calling suite. */
export function useMockSocketClock(): void {
  beforeEach(() => {
    vi.useFakeTimers()
    installMockWebSocket()
  })
  afterEach(() => vi.useRealTimers())
}

export function latestSocket(): MockWebSocket {
  return mockSockets[mockSockets.length - 1]!
}

export function sendReady(socket: MockWebSocket): void {
  socket.receive(JSON.stringify({ type: 'e2ee_ready' }))
}

/** Completes the legacy-framed handshake; needs the prefixed e2ee fixture mocked in. */
export function authenticate(socket: MockWebSocket): void {
  socket.open()
  sendReady(socket)
  socket.receive('encrypted:{"type":"e2ee_authenticated"}')
}

export function rejectHandshake(socket: MockWebSocket): void {
  socket.receive('encrypted:{"type":"e2ee_error","error":{"code":"unauthorized"}}')
}

export function connectClient(onState?: Parameters<typeof connect>[3]) {
  const client = connect('ws://desktop.invalid', 'token', 'server-key', onState)
  return { client, socket: latestSocket() }
}

export function connectAuthenticated() {
  const connection = connectClient()
  authenticate(connection.socket)
  return connection
}

export function sentRequests(socket: MockWebSocket, method: string): SentRpcRequest[] {
  return socket.sent
    .map((payload) => JSON.parse(String(payload).replace(/^encrypted:/, '')) as SentRpcRequest)
    .filter((request) => request.method === method)
}

export function sentRequest(socket: MockWebSocket, method: string): SentRpcRequest {
  const request = sentRequests(socket, method)[0]
  if (!request) {
    throw new Error(`Request not sent: ${method}`)
  }
  return request
}

export function receiveSealed(socket: MockWebSocket, message: unknown): void {
  socket.receive(`encrypted:${JSON.stringify(message)}`)
}

export function receiveStreaming(socket: MockWebSocket, id: string, result: unknown): void {
  receiveSealed(socket, {
    id,
    ok: true,
    streaming: true,
    result,
    _meta: { runtimeId: 'r1' }
  })
}

export function receiveUnauthorized(socket: MockWebSocket, id: string): void {
  receiveSealed(socket, {
    id,
    ok: false,
    error: { code: 'unauthorized', message: 'Unauthorized' }
  })
}

export function terminalOutput(streamId: number, chunk: string): Uint8Array {
  return encodeTerminalStreamFrame({
    opcode: TerminalStreamOpcode.Output,
    streamId,
    seq: 1,
    payload: new TextEncoder().encode(chunk)
  })
}

export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

/** The latest settled state of a request, readable without awaiting it under fake timers. */
export function trackOutcome(request: Promise<unknown>): () => string {
  let outcome = 'pending'
  request.then(
    () => {
      outcome = 'resolved'
    },
    (error: Error) => {
      outcome = error.message
    }
  )
  return () => outcome
}

/** Resolves to the rejection, or null when the request succeeds. */
export function settledError(request: Promise<unknown>): Promise<Error | null> {
  return request.then(
    () => null,
    (error: Error) => error
  )
}
