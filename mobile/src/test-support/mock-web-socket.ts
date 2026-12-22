import { afterEach, vi } from 'vitest'

type CloseEvent = { code?: number; reason?: string; wasClean?: boolean }

/** A socket the suite drives by hand: nothing opens, closes or arrives until a test says so. */
export class MockWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readonly CONNECTING = MockWebSocket.CONNECTING
  readonly OPEN = MockWebSocket.OPEN
  readonly CLOSING = MockWebSocket.CLOSING
  readonly CLOSED = MockWebSocket.CLOSED

  readyState: number = MockWebSocket.CONNECTING
  bufferedAmount = 0
  onopen: (() => void) | null = null
  onclose: ((event?: CloseEvent) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  /** False models a platform that never reports the close it was asked for. */
  emitCloseOnClose = true
  readonly sent: (string | Uint8Array)[] = []
  readonly close = vi.fn(() => {
    if (this.readyState === MockWebSocket.CLOSED) {
      return
    }
    this.readyState = MockWebSocket.CLOSED
    if (this.emitCloseOnClose) {
      this.onclose?.()
    }
  })

  constructor(readonly endpoint: string) {
    mockSockets.push(this)
  }

  send(payload: string | Uint8Array): void {
    this.sent.push(payload)
  }

  open(): void {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }

  receive(data: unknown): void {
    this.onmessage?.({ data })
  }

  serverClose(code: number, reason = ''): void {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.({ code, reason, wasClean: true })
  }
}

/** Every socket dialled since `installMockWebSocket`, oldest first. */
export const mockSockets: MockWebSocket[] = []

const originalWebSocket = globalThis.WebSocket

/** Replaces the global socket for one test; the suite's afterEach puts the original back. */
export function installMockWebSocket(): void {
  mockSockets.length = 0
  Object.assign(globalThis, { WebSocket: MockWebSocket })
}

afterEach(() => {
  Object.assign(globalThis, { WebSocket: originalWebSocket })
})
