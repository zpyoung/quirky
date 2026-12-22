import { vi, type Mock } from 'vitest'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'
import { createSubscriptionRegistryDouble } from './subscription-registry-test-double'
import { makeRequest, streamSink, type DataListener } from './terminal-multiplex-test-harness'

export const PTY_ID = 'pty-1'
export const phoneClient = { id: 'phone-1', type: 'mobile' }
export const binaryParams = {
  terminal: 'terminal-1',
  client: phoneClient,
  capabilities: { terminalBinaryStream: 1 }
}
export const leaseOnlyParams = {
  terminal: 'terminal-1',
  client: phoneClient,
  capabilities: { terminalBinaryStream: 1, mobileInputLeaseOnly: 1 }
}
export const desktopBinaryParams = {
  terminal: 'terminal-1',
  client: { id: 'desktop-1', type: 'desktop' },
  capabilities: { terminalBinaryStream: 1 }
}

/** Runtime double for `terminal.subscribe` against a live 80x24 pty with a real-shaped registry. */
export function stubSubscribeRuntime(overrides: Record<string, unknown> = {}) {
  const registry = createSubscriptionRegistryDouble()
  const listeners: DataListener[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This partial runtime supplies the terminal RPC methods these tests invoke.
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    registerOwnedSubscriptionCleanup: registry.registerOwnedSubscriptionCleanup,
    cleanupSubscription: registry.cleanupSubscription,
    cleanupSubscriptionIfOwnedByConnection: registry.cleanupSubscriptionIfOwnedByConnection,
    getSubscriptionRegistrationVersion: registry.getSubscriptionRegistrationVersion,
    releaseSubscriptionByRequest: registry.releaseSubscriptionByRequest,
    subscribeToPtyExit: vi.fn(() => vi.fn()),
    // Why: subscribe streams register as remote view subscribers for Phase-5
    // query-authority suppression (terminal-query-authority.md).
    registerRemoteTerminalViewSubscriber: vi.fn(() => vi.fn()),
    requestRendererTerminalTabMount: vi.fn(() => false),
    resolveLeafForHandle: vi.fn(() => ({ ptyId: PTY_ID })),
    handleMobileSubscribe: vi.fn().mockResolvedValue(true),
    handleMobileUnsubscribe: vi.fn(),
    subscribeToTerminalData: vi.fn((_ptyId: string, listener: DataListener) => {
      listeners.push(listener)
      return vi.fn()
    }),
    readTerminal: vi.fn().mockResolvedValue({ tail: [], truncated: false }),
    serializeTerminalBuffer: vi
      .fn()
      .mockResolvedValue({ data: 'snapshot', cols: 80, rows: 24, seq: 4 }),
    getTerminalSize: vi.fn().mockReturnValue({ cols: 80, rows: 24 }),
    isTerminalAlternateScreen: vi.fn().mockReturnValue(false),
    subscribeToTerminalResize: vi.fn(() => vi.fn()),
    subscribeToFitOverrideChanges: vi.fn(() => vi.fn()),
    getMobileDisplayMode: vi.fn(() => 'auto'),
    getLayout: vi.fn(() => ({ seq: 1 })),
    getDriver: vi.fn(() => ({ kind: 'idle' })),
    ...overrides
  } as unknown as QuirkyRuntimeService
  return { runtime, registry, listeners }
}

type PhoneConnection = {
  connectionId: string
  signal: AbortSignal | undefined
  sendBinary: Mock<() => void>
  registerBinaryStreamHandler: Mock<() => () => void>
}

/** Transport options for a phone socket whose frames are not inspected. */
export const phoneConnection = (connectionId: string, signal?: AbortSignal): PhoneConnection => ({
  connectionId,
  signal,
  sendBinary: vi.fn(),
  registerBinaryStreamHandler: vi.fn(() => vi.fn())
})

/** Dispatches `terminal.subscribe` over a transport that records replies, frames and handlers. */
export function startSubscribe(
  runtime: QuirkyRuntimeService,
  params: unknown = binaryParams,
  { connectionId = 'conn-phone', signal }: { connectionId?: string; signal?: AbortSignal } = {}
) {
  const sink = streamSink()
  const done = new RpcDispatcher({ runtime, methods: TERMINAL_METHODS }).dispatchStreaming(
    makeRequest('terminal.subscribe', params),
    sink.reply,
    { signal, connectionId, ...sink.transport }
  )
  return { ...sink, done }
}
