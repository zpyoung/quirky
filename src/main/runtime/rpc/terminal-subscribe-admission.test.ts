import './unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../quirky-runtime'
import type { RpcRequest } from './core'
import { RpcDispatcher } from './dispatcher'
import { TERMINAL_METHODS } from './methods/terminal'
import { TerminalUnsubscribe } from '../../../shared/rpc-contract/terminal-viewport-schemas-params'
import { pendingPtyWaits, resultTypes } from './terminal-multiplex-test-harness'
import {
  PTY_ID,
  binaryParams,
  leaseOnlyParams,
  phoneConnection,
  stubSubscribeRuntime
} from './terminal-subscribe-fixture'

const SUBSCRIPTION_ID = 'terminal-1:phone-1'
const mobileParams = { ...binaryParams, viewport: { cols: 40, rows: 20 } }

let nextRequestId = 0
const request = (method: string, params: unknown): RpcRequest => ({
  id: `req-${++nextRequestId}`,
  authToken: 'tok',
  method,
  params
})
const subscribeRequest = (params: unknown): RpcRequest => request('terminal.subscribe', params)
const unsubscribeRequest = (): RpcRequest =>
  request('terminal.unsubscribe', { subscriptionId: SUBSCRIPTION_ID })
/** What a phone that addresses its request sends; the slot fields stay for older hosts. */
const phoneUnsubscribeParams = (requestId: string) => ({
  subscriptionId: SUBSCRIPTION_ID,
  client: { id: 'phone-1' },
  requestId
})
const requestUnsubscribe = (requestId: string): RpcRequest =>
  request('terminal.unsubscribe', phoneUnsubscribeParams(requestId))

const flush = (ms = 20): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))

/** `waitForLeafPtyId` stays pending until `spawn`, which also makes the leaf resolve. */
function delayedSpawn() {
  const { waits, waitForLeafPtyId } = pendingPtyWaits()
  let ready = false
  return {
    waitForLeafPtyId,
    leaf: () => ({ ptyId: ready ? PTY_ID : null }),
    spawn: (): void => {
      ready = true
      for (const wait of waits.splice(0)) {
        wait.resolve(PTY_ID)
      }
    }
  }
}

function withDispatcher(runtime: QuirkyRuntimeService) {
  const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_METHODS })
  /** Subscribes a phone and records its replies. */
  const subscribe = (
    subscription: RpcRequest = subscribeRequest(mobileParams),
    options = phoneConnection('conn-a')
  ) => {
    const messages: string[] = []
    const done = dispatcher.dispatchStreaming(
      subscription,
      (message) => messages.push(message),
      options
    )
    return { messages, done }
  }
  const send = async (rpc: RpcRequest, connectionId?: string): Promise<string[]> => {
    const replies: string[] = []
    await dispatcher.dispatchStreaming(
      rpc,
      (reply) => replies.push(reply),
      connectionId ? { connectionId } : undefined
    )
    return replies
  }
  return { dispatcher, subscribe, send }
}

function startStub(overrides: Record<string, unknown> = {}) {
  const ptyWaits = delayedSpawn()
  const { runtime, registry } = stubSubscribeRuntime({
    resolveLeafForHandle: vi.fn(ptyWaits.leaf),
    waitForLeafPtyId: ptyWaits.waitForLeafPtyId,
    readTerminal: vi.fn().mockResolvedValue({ tail: ['scrollback'], truncated: false }),
    ...overrides
  })
  return { runtime, registry, spawn: ptyWaits.spawn, ...withDispatcher(runtime) }
}

/** A stub whose pty is already live. */
const liveStub = (overrides: Record<string, unknown> = {}) =>
  startStub({ resolveLeafForHandle: vi.fn(() => ({ ptyId: PTY_ID })), ...overrides })

/** The real runtime, with only handle resolution, the pty wait, the scrollback read and tab mounting doubled. */
function startRealRuntime() {
  const runtime = new QuirkyRuntimeService()
  const sizes = new Map<string, { cols: number; rows: number }>([[PTY_ID, { cols: 120, rows: 40 }]])
  const setPtyController = (onResize: () => void = () => {}): void =>
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      resize: (ptyId, cols, rows) => {
        sizes.set(ptyId, { cols, rows })
        onResize()
        return true
      },
      getSize: (ptyId) => sizes.get(ptyId) ?? null
    })
  setPtyController()
  const ptyWaits = delayedSpawn()
  vi.spyOn(runtime, 'resolveLeafForHandle').mockImplementation(ptyWaits.leaf)
  vi.spyOn(runtime, 'waitForLeafPtyId').mockImplementation(ptyWaits.waitForLeafPtyId)
  vi.spyOn(runtime, 'readTerminal').mockResolvedValue({
    handle: 'terminal-1',
    status: 'running',
    tail: [],
    truncated: false,
    nextCursor: null
  })
  vi.spyOn(runtime, 'requestRendererTerminalTabMount').mockReturnValue(false)
  return { runtime, spawn: ptyWaits.spawn, setPtyController, ...withDispatcher(runtime) }
}

const waitingForPty = (runtime: QuirkyRuntimeService, calls = 1) =>
  vi.waitFor(() => expect(runtime.waitForLeafPtyId).toHaveBeenCalledTimes(calls))
const joined = (runtime: QuirkyRuntimeService, calls = 1) =>
  vi.waitFor(() => expect(runtime.handleMobileSubscribe).toHaveBeenCalledTimes(calls))

describe('terminal.subscribe registers at admission', () => {
  it('lets an unsubscribe end a subscribe that is still waiting for its pty', async () => {
    const { runtime, registry, spawn, subscribe, send } = startStub()
    const { messages, done } = subscribe()
    await waitingForPty(runtime)

    const replies = await send(unsubscribeRequest(), 'conn-a')
    spawn()
    await flush()

    try {
      expect(JSON.parse(replies[0]!).result).toEqual({ unsubscribed: true })
      expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBeUndefined()
      expect(runtime.handleMobileSubscribe).not.toHaveBeenCalled()
      expect(resultTypes(messages)).toEqual(['end'])
    } finally {
      registry.cleanupSubscriptionsForConnection('conn-a')
      await done
    }
  })

  it('leaves the desktop driver idle when the phone leaves before the pty is ready', async () => {
    const { runtime, spawn, subscribe, send } = startRealRuntime()
    const { messages, done } = subscribe()
    await waitingForPty(runtime)

    await send(unsubscribeRequest(), 'conn-a')
    spawn()
    await flush()

    try {
      expect(runtime.getDriver(PTY_ID).kind).toBe('idle')
      expect(runtime.getTerminalFitOverride(PTY_ID)).toBeNull()
      expect(resultTypes(messages)).toEqual(['end'])
    } finally {
      runtime.cleanupSubscriptionsForConnection('conn-a')
      await done
    }
  })

  it('ends a pending subscribe replaced by the same slot without adding its presence', async () => {
    const { runtime, registry, spawn, subscribe } = startStub()
    const first = subscribe()
    await waitingForPty(runtime)
    const second = subscribe(subscribeRequest(mobileParams), phoneConnection('conn-b'))
    await waitingForPty(runtime, 2)
    const replacement = registry.peekCleanup(SUBSCRIPTION_ID)

    spawn()
    await first.done
    await vi.waitFor(() => expect(runtime.handleMobileSubscribe).toHaveBeenCalled())
    await flush()

    try {
      expect(resultTypes(first.messages)).toEqual(['end'])
      // Only the replacement joins; the evicted request never adds presence behind it.
      expect(runtime.handleMobileSubscribe).toHaveBeenCalledOnce()
      expect(runtime.handleMobileUnsubscribe).not.toHaveBeenCalled()
      expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBe(replacement)
    } finally {
      registry.cleanupSubscriptionsForConnection('conn-b')
      await second.done
    }
  })

  it('leaves the desktop driver idle when the phone leaves during the phone-fit layout', async () => {
    const { runtime, setPtyController, subscribe } = startRealRuntime()
    let leaveDuringLayout = true
    setPtyController(() => {
      // The phone's unsubscribe lands while handleMobileSubscribe awaits its layout.
      if (leaveDuringLayout) {
        leaveDuringLayout = false
        runtime.cleanupSubscriptionIfOwnedByConnection(SUBSCRIPTION_ID, 'conn-a')
      }
    })
    vi.spyOn(runtime, 'resolveLeafForHandle').mockReturnValue({ ptyId: PTY_ID })
    const { messages, done } = subscribe()

    await vi.waitFor(() => expect(leaveDuringLayout).toBe(false))
    await done

    await vi.waitFor(() => expect(runtime.getDriver(PTY_ID).kind).toBe('idle'), {
      timeout: 2_000
    })
    expect(resultTypes(messages)).toEqual(['end'])
  })

  it('leaves no registration when the request aborts while the pty is pending', async () => {
    const { runtime, registry, spawn, subscribe } = startStub()
    const abort = new AbortController()
    const { messages, done } = subscribe(
      subscribeRequest(mobileParams),
      phoneConnection('conn-a', abort.signal)
    )
    await waitingForPty(runtime)

    abort.abort()
    spawn()
    await done
    await flush()

    expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBeUndefined()
    expect(runtime.handleMobileSubscribe).not.toHaveBeenCalled()
    expect(runtime.subscribeToTerminalData).not.toHaveBeenCalled()
    expect(resultTypes(messages)).toEqual(['end'])
  })

  it('does not follow a released stream end with an error', async () => {
    let rejectSubscribe = (_error: Error): void => {}
    const { runtime, registry, subscribe } = liveStub({
      handleMobileSubscribe: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            rejectSubscribe = reject
          })
      )
    })
    const { messages, done } = subscribe(subscribeRequest(leaseOnlyParams))
    await joined(runtime)

    registry.cleanupSubscriptionIfOwnedByConnection(SUBSCRIPTION_ID, 'conn-a')
    rejectSubscribe(new Error('subscribe_failed'))
    await done

    expect(messages.map((message) => JSON.parse(message))).toEqual([
      expect.objectContaining({ ok: true, result: { type: 'end' } })
    ])
  })

  it('fails without end when the stream errors before anything released it', async () => {
    const { runtime, registry, subscribe } = liveStub({
      handleMobileSubscribe: vi.fn().mockRejectedValue(new Error('subscribe_failed'))
    })
    const { messages, done } = subscribe(subscribeRequest(leaseOnlyParams))
    await done

    expect(messages.map((message) => JSON.parse(message).ok)).toEqual([false])
    expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBeUndefined()
    // Presence was added before the await, so the failed request still removes it.
    expect(runtime.handleMobileUnsubscribe).toHaveBeenCalledWith(PTY_ID, 'phone-1')
  })
})

describe('terminal.subscribe characterization', () => {
  const neverSpawns = () => ({
    waitForLeafPtyId: vi.fn().mockRejectedValue(new Error('Timed out waiting for PTY to spawn'))
  })

  it('answers a dead pty with a scrollback preview, then one end, and keeps no registration', async () => {
    const { runtime, registry, subscribe } = startStub(neverSpawns())
    const { messages, done } = subscribe()
    await done

    expect(runtime.waitForLeafPtyId).toHaveBeenCalled()
    expect(messages.map((message) => JSON.parse(message).result)).toEqual([
      { type: 'subscribed', streamId: null, lines: ['scrollback'], truncated: false },
      { type: 'end' }
    ])
    expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBeUndefined()
  })

  it('stops listening to a long-lived IPC signal once the stream is released', async () => {
    const { runtime, registry, subscribe } = liveStub()
    // IPC keeps one controller per subscription id and it outlives the dispatch.
    const ipcSubscription = new AbortController()
    const addAbort = vi.spyOn(ipcSubscription.signal, 'addEventListener')
    const removeAbort = vi.spyOn(ipcSubscription.signal, 'removeEventListener')
    const { messages, done } = subscribe(
      subscribeRequest(mobileParams),
      phoneConnection('ipc-a', ipcSubscription.signal)
    )
    await joined(runtime)
    expect(addAbort).toHaveBeenCalledWith('abort', expect.any(Function), { once: true })

    registry.cleanupSubscriptionIfOwnedByConnection(SUBSCRIPTION_ID, 'ipc-a')
    await done

    expect(removeAbort).toHaveBeenCalledWith('abort', addAbort.mock.calls[0]![1])
    ipcSubscription.abort()
    await flush()
    expect(runtime.handleMobileUnsubscribe).toHaveBeenCalledOnce()
    expect(resultTypes(messages).filter((type) => type === 'end')).toHaveLength(1)
  })

  it('ends a stream when its IPC subscription is aborted', async () => {
    const { runtime, registry, subscribe } = liveStub()
    const ipcSubscription = new AbortController()
    const { messages, done } = subscribe(
      subscribeRequest(mobileParams),
      phoneConnection('ipc-a', ipcSubscription.signal)
    )
    await joined(runtime)

    ipcSubscription.abort()
    await done

    expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBeUndefined()
    expect(runtime.handleMobileUnsubscribe).toHaveBeenCalledWith(PTY_ID, 'phone-1')
    expect(resultTypes(messages).at(-1)).toBe('end')
  })

  it('rejects a phone without binary streaming before it can replace the live stream', async () => {
    const { runtime, registry, send } = startStub(neverSpawns())
    const live = vi.fn()
    registry.registerOwnedSubscriptionCleanup(SUBSCRIPTION_ID, live, 'conn-a')

    // A pre-binary phone subscribing to a pty that never spawned: this used to get a preview and end.
    const messages = await send(
      subscribeRequest({ terminal: 'terminal-1', client: { id: 'phone-1', type: 'mobile' } }),
      'conn-b'
    )

    expect(JSON.parse(messages[0]!)).toMatchObject({
      ok: false,
      error: { message: 'binary_terminal_stream_required' }
    })
    expect(messages).toHaveLength(1)
    expect(runtime.waitForLeafPtyId).not.toHaveBeenCalled()
    expect(live).not.toHaveBeenCalled()
    expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBe(live)
  })
})

describe('terminal.unsubscribe addressed by request', () => {
  it('does not let a replaced request end the newer stream on the same slot', async () => {
    const { runtime, registry, subscribe, send } = liveStub()
    const older = subscribeRequest(mobileParams)
    const first = subscribe(older)
    await joined(runtime)
    const second = subscribe()
    await joined(runtime, 2)
    const replacement = registry.peekCleanup(SUBSCRIPTION_ID)

    // The phone disposes the older stream only after the newer one registered.
    await send(requestUnsubscribe(older.id), 'conn-a')
    await flush()

    try {
      expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBe(replacement)
      expect(resultTypes(second.messages)).not.toContain('end')
    } finally {
      registry.cleanupSubscriptionsForConnection('conn-a')
      await Promise.all([first.done, second.done])
    }
  })

  it('ends a subscribe still waiting for its pty, addressed by its request id', async () => {
    const { runtime, spawn, subscribe, send } = startRealRuntime()
    const pending = subscribeRequest(mobileParams)
    const { messages, done } = subscribe(pending)
    await waitingForPty(runtime)

    await send(requestUnsubscribe(pending.id), 'conn-a')
    spawn()
    await flush()

    try {
      expect(runtime.getDriver(PTY_ID).kind).toBe('idle')
      expect(runtime.getTerminalFitOverride(PTY_ID)).toBeNull()
      expect(resultTypes(messages)).toEqual(['end'])
    } finally {
      runtime.cleanupSubscriptionsForConnection('conn-a')
      await done
    }
  })

  it.each([
    ['an unknown request', () => 'req-unknown'],
    ['the unsubscribe itself', (unsubscribeId: string) => unsubscribeId],
    ['a non-terminal stream', () => 'req-tabs']
  ])('treats %s as a no-op without touching the slot', async (_label, target) => {
    const { runtime, registry, subscribe, send } = liveStub()
    const tabsCleanup = vi.fn()
    registry.registerSubscriptionCleanup('session.tabs:conn-a:wt:req-tabs', tabsCleanup, 'conn-a')
    const { messages, done } = subscribe()
    await joined(runtime)
    const live = registry.peekCleanup(SUBSCRIPTION_ID)

    const unsubscribe = requestUnsubscribe('')
    const replies = await send(
      { ...unsubscribe, params: phoneUnsubscribeParams(target(unsubscribe.id)) },
      'conn-a'
    )
    await flush()

    try {
      expect(JSON.parse(replies[0]!).result).toEqual({ unsubscribed: true })
      expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBe(live)
      expect(resultTypes(messages)).not.toContain('end')
      expect(tabsCleanup).not.toHaveBeenCalled()
    } finally {
      registry.cleanupSubscriptionsForConnection('conn-a')
      await done
    }
  })

  it('is a no-op on a socket without a connection id', async () => {
    const { runtime, registry, subscribe, send } = liveStub()
    const live = subscribeRequest(mobileParams)
    const { done } = subscribe(live)
    await joined(runtime)
    const liveCleanup = registry.peekCleanup(SUBSCRIPTION_ID)

    await send(requestUnsubscribe(live.id))
    await flush()

    try {
      expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBe(liveCleanup)
    } finally {
      registry.cleanupSubscriptionsForConnection('conn-a')
      await done
    }
  })

  it('lets a host without the field strip it and end the slot, as before', async () => {
    // The shape every earlier host validates `terminal.unsubscribe` with; it is not strict.
    const legacySchema = TerminalUnsubscribe.omit({ requestId: true })
    const legacyParams = legacySchema.parse(phoneUnsubscribeParams('req-any'))
    expect(legacyParams).toEqual({ subscriptionId: SUBSCRIPTION_ID, client: { id: 'phone-1' } })

    const { runtime, registry, subscribe, send } = liveStub()
    const { messages, done } = subscribe()
    await joined(runtime)

    await send(request('terminal.unsubscribe', legacyParams), 'conn-a')
    await done

    expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBeUndefined()
    expect(resultTypes(messages).at(-1)).toBe('end')
  })

  it('never lets a back-to-back unsubscribe overtake the subscribe it names', async () => {
    const { runtime, registry, subscribe, send } = liveStub()
    const register = vi.spyOn(runtime, 'registerOwnedSubscriptionCleanup')
    const release = vi.spyOn(runtime, 'releaseSubscriptionByRequest')
    const subscription = subscribeRequest(mobileParams)
    const { messages, done } = subscribe(subscription)
    const unsubscribing = send(requestUnsubscribe(subscription.id), 'conn-a')
    await Promise.all([done, unsubscribing])
    await flush()

    expect(register.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0]!)
    expect(registry.peekCleanup(SUBSCRIPTION_ID)).toBeUndefined()
    expect(registry.requestAddressCount()).toBe(0)
    expect(resultTypes(messages).filter((type) => type === 'end')).toHaveLength(1)
  })

  it('heals a half-open socket: the replay on a new socket is what the leave ends', async () => {
    const { runtime, spawn, subscribe, send } = startRealRuntime()
    spawn()
    // Replay after a reconnect resends the same request id on the new socket.
    const replayed = subscribeRequest(mobileParams)
    const halfOpen = subscribe(replayed, phoneConnection('conn-1'))
    await vi.waitFor(() => expect(runtime.getDriver(PTY_ID).kind).toBe('mobile'))

    const replay = subscribe(replayed, phoneConnection('conn-2'))
    await halfOpen.done
    expect(resultTypes(halfOpen.messages).at(-1)).toBe('end')

    await send(requestUnsubscribe(replayed.id), 'conn-2')
    await replay.done

    await vi.waitFor(() => expect(runtime.getDriver(PTY_ID).kind).toBe('idle'), {
      timeout: 2_000
    })
    // The half-open socket's eventual close finds nothing of its own left.
    runtime.cleanupSubscriptionsForConnection('conn-1')
    expect(runtime.getDriver(PTY_ID).kind).toBe('idle')
  })
})
