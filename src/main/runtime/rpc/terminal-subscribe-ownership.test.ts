import './unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeTerminalWait } from '../../../shared/runtime-types'
import { TerminalStreamOpcode } from '../../../shared/terminal-stream-protocol'
import { QuirkyRuntimeService } from '../quirky-runtime'
import { RuntimeSubscriptionRegistry } from '../runtime-subscription-registry'
import type { RpcRequest } from './core'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'
import { framesOf, makeRequest, resultTypes } from './terminal-multiplex-test-harness'
import {
  PTY_ID,
  binaryParams,
  leaseOnlyParams,
  phoneConnection,
  startSubscribe,
  stubSubscribeRuntime
} from './terminal-subscribe-fixture'

const SUBSCRIPTION_ID = 'terminal-1:phone-1'
// No viewport: keeps the branch off the remote-desktop registration path so the test
// isolates the post-rebind snapshot continuation.
const legacyParams = { terminal: 'terminal-1', client: { id: 'phone-1', type: 'desktop' } }

const subscribeRequest = (params: unknown): RpcRequest => makeRequest('terminal.subscribe', params)
const unsubscribeRequest = (subscriptionId: string): RpcRequest => ({
  ...makeRequest('terminal.unsubscribe', { subscriptionId, client: { id: 'phone-1' } }),
  id: 'req-unsub'
})
const flush = (ms = 20): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))

/** Records each pty-exit observer so a test can fire the exit itself. */
function ownershipRuntime(overrides: Record<string, unknown> = {}) {
  const exitListeners: (() => void)[] = []
  const stub = stubSubscribeRuntime({
    subscribeToPtyExit: vi.fn((_ptyId: string, listener: () => void) => {
      exitListeners.push(listener)
      return vi.fn()
    }),
    ...overrides
  })
  const dispatcher = new RpcDispatcher({ runtime: stub.runtime, methods: TERMINAL_METHODS })
  const subscribe = (params: unknown, connectionId: string, signal?: AbortSignal): Promise<void> =>
    dispatcher.dispatchStreaming(
      subscribeRequest(params),
      vi.fn(),
      phoneConnection(connectionId, signal)
    )
  const unsubscribe = async (connectionId: string): Promise<unknown> => {
    const replies: string[] = []
    // Why dispatchStreaming: websocket requests route through it even for
    // non-streaming methods, and it is the only path that carries connectionId.
    await dispatcher.dispatchStreaming(
      unsubscribeRequest(SUBSCRIPTION_ID),
      (reply) => replies.push(reply),
      { connectionId }
    )
    await flush()
    return JSON.parse(replies[0]!).result
  }
  const registered = () => stub.registry.peekCleanup(SUBSCRIPTION_ID)
  return { ...stub, exitListeners, dispatcher, subscribe, unsubscribe, registered }
}

/** A pty that already exited, so the observer fires before it can be disposed. */
const alreadyExited = (unsubscribeExit: () => void = vi.fn()) => ({
  subscribeToPtyExit: vi.fn((_ptyId: string, listener: () => void) => {
    listener()
    return unsubscribeExit
  })
})

describe('terminal.subscribe teardown ownership', () => {
  // T4(b): the anti-leak guard — an abort that is still the current owner must tear down.
  it('tears down the current owner when its own connection aborts', async () => {
    const { runtime, subscribe, registered } = ownershipRuntime()
    const conn = new AbortController()
    void subscribe(binaryParams, 'conn-a', conn.signal)
    await vi.waitFor(() => expect(registered()).toBeDefined())

    conn.abort()
    await flush()

    expect(registered()).toBeUndefined()
    expect(runtime.handleMobileUnsubscribe).toHaveBeenCalledWith('pty-1', 'phone-1')
  })

  // T4(c): a genuine terminal exit still tears down.
  it('tears down the current owner when the PTY exits', async () => {
    const { exitListeners, subscribe, registered } = ownershipRuntime()
    void subscribe(binaryParams, 'conn-a')
    await vi.waitFor(() => expect(exitListeners).toHaveLength(1))

    exitListeners[0]!()
    await flush()

    expect(registered()).toBeUndefined()
  })

  it('disposes an already-exited PTY observer and the request-abort listener', async () => {
    const unsubscribeExit = vi.fn()
    const { subscribe } = ownershipRuntime(alreadyExited(unsubscribeExit))
    const conn = new AbortController()
    const addAbort = vi.spyOn(conn.signal, 'addEventListener')
    const removeAbort = vi.spyOn(conn.signal, 'removeEventListener')

    await subscribe(binaryParams, 'conn-a', conn.signal)

    expect(unsubscribeExit).toHaveBeenCalledOnce()
    expect(addAbort).toHaveBeenCalledOnce()
    expect(removeAbort).toHaveBeenCalledWith('abort', addAbort.mock.calls[0]![1])
  })

  // Why: the synchronous release runs cleanup before setup, so anything registered after it never gets torn down.
  it('registers nothing after an already-exited PTY releases the subscription', async () => {
    const { runtime, dispatcher } = ownershipRuntime(alreadyExited())
    const options = phoneConnection('conn-a')

    await dispatcher.dispatchStreaming(subscribeRequest(binaryParams), vi.fn(), options)
    await flush()

    expect(options.registerBinaryStreamHandler).not.toHaveBeenCalled()
    expect(runtime.subscribeToTerminalData).not.toHaveBeenCalled()
    expect(runtime.subscribeToTerminalResize).not.toHaveBeenCalled()
    expect(runtime.handleMobileSubscribe).not.toHaveBeenCalled()
  })

  it('registers no remote-desktop viewer when an already-exited PTY releases the legacy JSON stream', async () => {
    const updateRemoteDesktopViewer = vi.fn().mockResolvedValue(true)
    const { runtime, dispatcher } = ownershipRuntime({
      ...alreadyExited(),
      updateRemoteDesktopViewer
    })

    await dispatcher.dispatchStreaming(
      subscribeRequest({
        terminal: 'terminal-1',
        client: { id: 'desk-1', type: 'desktop' },
        viewport: { cols: 80, rows: 24 }
      }),
      vi.fn(),
      { connectionId: 'conn-a' }
    )
    await flush()

    expect(updateRemoteDesktopViewer).not.toHaveBeenCalled()
    expect(runtime.subscribeToTerminalData).not.toHaveBeenCalled()
  })

  // T8: the exit-waiter is only half the story — stale async continuations must be owned too.
  it('does not let a lease-only subscribe rejecting after a rebind retire the replacement', async () => {
    let failFirstSubscribe = (): void => {}
    const handleMobileSubscribe = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            failFirstSubscribe = () => reject(new Error('subscribe_failed'))
          })
      )
      .mockResolvedValue(true)
    const { subscribe, registered } = ownershipRuntime({ handleMobileSubscribe })

    void subscribe(leaseOnlyParams, 'conn-a').catch(() => undefined)
    await vi.waitFor(() => expect(handleMobileSubscribe).toHaveBeenCalledTimes(1))
    void subscribe(leaseOnlyParams, 'conn-b')
    await vi.waitFor(() => expect(handleMobileSubscribe).toHaveBeenCalledTimes(2))
    const live = registered()

    failFirstSubscribe()
    await flush()

    expect(registered()).toBe(live)
  })

  it('does not let a legacy JSON snapshot resuming after a rebind retire the replacement', async () => {
    let releaseFirstRead = (): void => {}
    const readTerminal = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirstRead = () => resolve({ tail: [], truncated: false })
          })
      )
      .mockResolvedValue({ tail: [], truncated: false })
    const { dispatcher, registered } = ownershipRuntime({ readTerminal })
    const subscribeLegacy = (connectionId: string): void =>
      void dispatcher.dispatchStreaming(subscribeRequest(legacyParams), vi.fn(), { connectionId })

    subscribeLegacy('conn-a')
    await vi.waitFor(() => expect(readTerminal).toHaveBeenCalledTimes(1))
    subscribeLegacy('conn-b')
    await vi.waitFor(() => expect(registered()).toBeDefined())
    await vi.waitFor(() => expect(readTerminal).toHaveBeenCalledTimes(2))
    const live = registered()

    releaseFirstRead()
    await flush()

    expect(registered()).toBe(live)
  })
})

describe('terminal.unsubscribe connection ownership', () => {
  // T5 stale-connection: the make-before-break migration case.
  it('ignores an unsubscribe from a connection that no longer owns the subscription', async () => {
    const { subscribe, unsubscribe, registered } = ownershipRuntime()
    void subscribe(binaryParams, 'conn-a')
    await vi.waitFor(() => expect(registered()).toBeDefined())
    void subscribe(binaryParams, 'conn-b')
    await flush()
    const live = registered()
    expect(live).toBeDefined()

    const reply = await unsubscribe('conn-a')

    expect(registered()).toBe(live)
    expect(reply).toEqual({ unsubscribed: false })
  })

  it.each(
    [binaryParams, leaseOnlyParams].flatMap((params) =>
      ['streaming', 'unary'].flatMap((transport) =>
        [SUBSCRIPTION_ID, 'terminal-1'].map((subscriptionId) => ({
          params,
          transport,
          subscriptionId
        }))
      )
    )
  )(
    'keeps the replacement when $transport unsubscribe of $subscriptionId yields',
    async ({ params, transport, subscriptionId }) => {
      const registry = new RuntimeSubscriptionRegistry()
      const { runtime, dispatcher } = ownershipRuntime({
        registerOwnedSubscriptionCleanup: registry.registerOwned.bind(registry),
        cleanupSubscriptionIfOwnedByConnection: registry.cleanupIfOwnedByConnection.bind(registry),
        getSubscriptionRegistrationVersion: registry.getRegistrationVersion.bind(registry)
      })
      const connection = phoneConnection('conn-a')
      const original = dispatcher.dispatchStreaming(subscribeRequest(params), vi.fn(), connection)
      await vi.waitFor(() => expect(runtime.handleMobileSubscribe).toHaveBeenCalledTimes(1))

      const replies: string[] = []
      const retiring =
        transport === 'streaming'
          ? dispatcher.dispatchStreaming(
              unsubscribeRequest(subscriptionId),
              (reply) => replies.push(reply),
              { connectionId: 'conn-a' }
            )
          : dispatcher
              .dispatch(unsubscribeRequest(subscriptionId), { connectionId: 'conn-a' })
              .then((reply) => replies.push(JSON.stringify(reply)))
      const replacementMessages: string[] = []
      const replacement = dispatcher.dispatchStreaming(
        { ...subscribeRequest(params), id: 'req-replacement' },
        (reply) => replacementMessages.push(reply),
        connection
      )
      await retiring

      try {
        expect(runtime.handleMobileSubscribe).toHaveBeenCalledTimes(2)
        expect(runtime.handleMobileUnsubscribe).toHaveBeenCalledTimes(1)
        expect(resultTypes(replacementMessages)).not.toContain('end')
        expect(JSON.parse(replies[0]!).result).toEqual({ unsubscribed: false })
      } finally {
        registry.cleanupForConnection('conn-a')
        await Promise.all([original, replacement])
      }
    }
  )

  it('rejects malformed unsubscribe params before capturing registration state', async () => {
    const { runtime, registry, dispatcher } = ownershipRuntime()
    const captureVersion = vi.spyOn(runtime, 'getSubscriptionRegistrationVersion')
    const cleanup = vi.fn()
    registry.registerSubscriptionCleanup(SUBSCRIPTION_ID, cleanup, 'conn-a')
    const replies: string[] = []

    await dispatcher.dispatchStreaming(
      { ...unsubscribeRequest(SUBSCRIPTION_ID), params: { subscriptionId: 42 } },
      (reply) => replies.push(reply),
      { connectionId: 'conn-a' }
    )

    expect(JSON.parse(replies[0]!)).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    expect(captureVersion).not.toHaveBeenCalled()
    expect(cleanup).not.toHaveBeenCalled()
    registry.cleanupSubscriptionsForConnection('conn-a')
  })

  // T5 same-connection: preservation — the owning connection may still unsubscribe.
  it('honors an unsubscribe from the connection that owns the subscription', async () => {
    const { subscribe, unsubscribe, registered } = ownershipRuntime()
    void subscribe(binaryParams, 'conn-a')
    await vi.waitFor(() => expect(registered()).toBeDefined())

    const reply = await unsubscribe('conn-a')

    expect(registered()).toBeUndefined()
    expect(reply).toEqual({ unsubscribed: true })
  })
})

describe('terminal.subscribe reconnect rebind (STA-4510)', () => {
  it('keeps the rebound live stream when the pre-reconnect connection aborts', async () => {
    const { runtime, registry, listeners } = stubSubscribeRuntime({
      // Mirrors bindTerminalWaiterAbort (quirky-runtime.ts:34183): abort rejects.
      waitForTerminal: vi.fn(
        (_handle: string, options?: { signal?: AbortSignal }) =>
          new Promise<RuntimeTerminalWait>((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(new Error('request_aborted')), {
              once: true
            })
          })
      )
    })

    // --- connection A: the original mobile socket -------------------------
    const connA = new AbortController()
    startSubscribe(runtime, binaryParams, { connectionId: 'conn-a', signal: connA.signal })
    await vi.waitFor(() => expect(listeners).toHaveLength(1))

    // --- connection B: the reconnect re-sends subscribe, no unsubscribe ----
    const connB = new AbortController()
    const { binaryFrames: framesB } = startSubscribe(runtime, binaryParams, {
      connectionId: 'conn-b',
      signal: connB.signal
    })
    await vi.waitFor(() => expect(listeners).toHaveLength(2))
    const liveListener = listeners[1]!
    const liveOutput = () => framesOf(framesB, TerminalStreamOpcode.Output)

    // Control: the rebound stream delivers output before the old socket is reaped.
    await flush(50)
    framesB.length = 0
    liveListener('before\r\n', { seq: 1, rawLength: 8 })
    await flush(50)
    expect(liveOutput()).not.toEqual([])

    // A's own cleanup already ran at rebind time; nothing more may fire after.
    const unsubscribesAfterRebind = vi.mocked(runtime.handleMobileUnsubscribe).mock.calls.length

    // --- the half-open socket A is finally detected and closed ------------
    // runtime-rpc.ts:1339-1341 aborts dispatches first, then sweeps the conn.
    connA.abort()
    registry.cleanupSubscriptionsForConnection('conn-a')
    await flush(0)

    // --- the live (rebound) stream must survive ---------------------------
    framesB.length = 0
    liveListener('after\r\n', { seq: 2, rawLength: 7 })
    await flush()
    expect(liveOutput()).not.toEqual([])
    expect(vi.mocked(runtime.handleMobileUnsubscribe).mock.calls.length).toBe(
      unsubscribesAfterRebind
    )
  })
})

// The stale-handle survival suite doubles subscribeToPtyExit, so it pins the wiring but
// not the predicate that decides whether a PTY counts as exited. This wires that one call to
// a real QuirkyRuntimeService, because a relay drop reaches the phone through the predicate.
describe('terminal subscribe when the relay dropped without an exit code', () => {
  type PtyInternals = {
    recordPtyWorktree: (
      ptyId: string,
      worktreeId: string,
      state?: { connected?: boolean }
    ) => unknown
    ptysById: Map<string, { connected: boolean; lastExitCode: number | null }>
  }

  /** A PTY whose relay dropped: connection lost, no exit code, process possibly still running. */
  function makeRelayDroppedRuntime(): QuirkyRuntimeService {
    const real = new QuirkyRuntimeService()
    const internals = real as unknown as PtyInternals
    internals.recordPtyWorktree(PTY_ID, 'wt-1', { connected: true })
    const pty = internals.ptysById.get(PTY_ID)!
    pty.connected = false
    expect(pty.lastExitCode).toBeNull()
    return real
  }

  it.each([
    { name: 'lease-only', params: leaseOnlyParams },
    {
      name: 'legacy JSON',
      params: { terminal: 'terminal-1', client: { id: 'desktop-1', type: 'desktop' } }
    },
    { name: 'binary', params: binaryParams }
  ])('does not end $name for a process that may still be running', async ({ params }) => {
    const real = makeRelayDroppedRuntime()
    const { runtime, registry } = stubSubscribeRuntime({
      waitForTerminal: vi.fn(() => Promise.reject(new Error('unexpected handle waiter'))),
      // The one call under test: the real exit predicate, not a double's opinion of it.
      subscribeToPtyExit: (ptyId: string, listener: () => void) =>
        real.subscribeToPtyExit(ptyId, listener)
    })
    const { messages, done } = startSubscribe(runtime, params, { connectionId: 'conn-1' })
    void done.catch(() => undefined)
    const subscriptionId = `terminal-1:${params.client.id}`

    await vi.waitFor(() => expect(registry.peekCleanup(subscriptionId)).toBeDefined())
    expect(resultTypes(messages)).not.toContain('end')

    // The host comes back and reports the real exit; only now may the lease retire.
    real.onPtyExit(PTY_ID, 0)
    await vi.waitFor(() => expect(registry.peekCleanup(subscriptionId)).toBeUndefined())
    expect(resultTypes(messages)).toContain('end')
  })
})
