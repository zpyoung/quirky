// Keep the mock module first: its vi.mock calls must register before the connection is imported.
import { bindPtyConnectionTestMocks } from './pty-connection-mocks.spec'
import { afterEach, beforeEach, vi } from 'vitest'
import { connectMockPanePty } from './pty-connection-test-connect-mock-pane'
import { buildPaneConnectionDeps, type PaneConnectionDeps } from './pty-connection-test-deps'
import {
  installTerminalTestGlobals,
  restoreTerminalTestGlobals
} from './pty-connection-test-environment'
import {
  createManager,
  createMockTransport,
  createPane,
  type ConnectCallbacks,
  type MockPane,
  type MockPaneManager,
  type MockTransport
} from './pty-connection-test-pane-fixtures'
import { createInitialStoreState } from './pty-connection-test-store-fixtures'
import type { StoreState } from './pty-connection-test-store-state'
import type { PanePtyBinding } from './pty-connection/pane-pty-binding'

export type PaneSuite = {
  /** Reassignable, so a case can swap in a whole store snapshot. */
  state: StoreState
  transports: MockTransport[]
  transportOptions: Record<string, unknown>[]
  deps: (overrides?: Record<string, unknown>) => PaneConnectionDeps
  queue: (transport?: MockTransport) => MockTransport
}

/** Fresh modules, store and window globals for every case that drives connectPanePty. */
export function installPaneConnectionSuite(seed?: (suite: PaneSuite) => void): PaneSuite {
  let subscribers: ((state: StoreState) => void)[] = []
  const suite: PaneSuite = {
    state: createInitialStoreState(() => suite.state),
    transports: [],
    transportOptions: [],
    deps: (overrides) => buildPaneConnectionDeps(() => suite.state, overrides),
    queue: (transport = createMockTransport()) => {
      suite.transports.push(transport)
      return transport
    }
  }

  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    suite.transports = []
    suite.transportOptions = []
    subscribers = []
    suite.state = createInitialStoreState(() => suite.state)
    seed?.(suite)
    bindPtyConnectionTestMocks({
      getState: () => suite.state,
      getTransportQueue: () => suite.transports,
      getTransportOptions: () => suite.transportOptions,
      getStoreSubscribers: () => subscribers,
      setStoreSubscribers: (next) => {
        subscribers = next
      }
    })
    await installTerminalTestGlobals()
  })

  afterEach(async () => {
    await restoreTerminalTestGlobals()
  })

  return suite
}

export function connectSuitePane(
  suite: PaneSuite,
  overrides: Record<string, unknown> = {},
  pane: MockPane = createPane(1),
  manager: MockPaneManager = createManager(1)
): Promise<PanePtyBinding> {
  return connectMockPanePty(pane, manager, suite.deps(overrides))
}

/** Queues a transport for `ptyId` that keeps the callbacks the connection hands to connect(). */
export function queueCapturingTransport(
  suite: PaneSuite,
  ptyId: string,
  connectResult: unknown = ptyId
): { transport: MockTransport; callbacks: () => ConnectCallbacks } {
  const transport = createMockTransport(ptyId)
  let captured: ConnectCallbacks | undefined
  transport.connect.mockImplementation(async ({ callbacks }: { callbacks?: ConnectCallbacks }) => {
    captured = callbacks
    return connectResult
  })
  suite.queue(transport)
  return {
    transport,
    callbacks: () => {
      if (!captured) {
        throw new Error(`connect() was never called for ${ptyId}`)
      }
      return captured
    }
  }
}
