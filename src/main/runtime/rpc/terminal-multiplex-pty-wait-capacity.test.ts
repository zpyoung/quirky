import './unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '../../../shared/terminal-stream-protocol'
import {
  TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION,
  TERMINAL_MULTIPLEX_MAX_PENDING_PTY_WAITS_PER_CONNECTION,
  TERMINAL_MULTIPLEX_MAX_QUEUED_PTY_WAITS_PER_CONNECTION
} from '../../../shared/terminal-multiplex-flow-control'
import { createMultiplexPtyWaitAdmission } from './methods/terminal/terminal-multiplex-pty-wait-admission'
import {
  countedRegistrations,
  decodeFrames,
  deferred,
  desktopSubscribeParams,
  frameTexts,
  pendingPtyWaits,
  results,
  resultTypes,
  resultsOfType,
  startMultiplex
} from './terminal-multiplex-test-harness'
import { startSubscribe, stubSubscribeRuntime } from './terminal-subscribe-fixture'

const noLeaf = () => vi.fn().mockReturnValue({ ptyId: null })
const sentOpcodes = (frames: Uint8Array[]) => decodeFrames(frames).map((frame) => frame.opcode)
const errorTexts = (frames: Uint8Array[]) => frameTexts(frames, TerminalStreamOpcode.Error)
const phoneSubscribe = (streamId: number) => ({
  streamId,
  terminal: 'terminal-1',
  client: { id: 'phone-1', type: 'mobile' }
})

async function startReadyDesktop(overrides: Parameters<typeof startMultiplex>[0]) {
  const harness = startMultiplex(overrides)
  await harness.ready()
  return harness
}

describe('terminal multiplex RPC', () => {
  it('settles mobile multiplex PTY waits when the stream signal aborts before PTY spawn', async () => {
    const controller = new AbortController()
    const { waits, waitForLeafPtyId } = pendingPtyWaits()
    const harness = startMultiplex(
      { resolveLiveLeafForHandle: noLeaf(), waitForLeafPtyId },
      { signal: controller.signal, connectionId: 'conn-phone-multiplex' }
    )
    await harness.ready()
    harness.subscribe(phoneSubscribe(7))

    await vi.waitFor(() => expect(waitForLeafPtyId).toHaveBeenCalled())
    expect(waitForLeafPtyId).toHaveBeenCalledWith('terminal-1', 10_000, expect.any(AbortSignal))

    controller.abort()
    await vi.waitFor(() => expect(waits[0]?.signal?.aborted).toBe(true))
    expect(harness.runtime.readTerminal).not.toHaveBeenCalled()
    expect(results(harness.messages).filter((result) => result?.streamId === 7)).toEqual([])
    expect(sentOpcodes(harness.binaryFrames)).not.toContain(TerminalStreamOpcode.Error)

    await harness.close()
  })

  it("waits for a desktop multiplex subscriber's PTY before retiring the terminal", async () => {
    const pty = deferred<string>()
    const waitForLeafPtyId = vi.fn(() => pty.promise)
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: noLeaf(),
      requestRendererTerminalTabMount: vi.fn(),
      waitForLeafPtyId
    })
    harness.subscribe(desktopSubscribeParams())
    await vi.waitFor(() => expect(waitForLeafPtyId).toHaveBeenCalled())

    expect(harness.runtime.requestRendererTerminalTabMount).toHaveBeenCalledWith('terminal-1')
    expect(errorTexts(harness.binaryFrames)).toEqual([])

    pty.resolve('pty-1')
    await vi.waitFor(() =>
      expect(sentOpcodes(harness.binaryFrames)).toContain(TerminalStreamOpcode.SnapshotChunk)
    )
    expect(errorTexts(harness.binaryFrames)).toEqual([])

    await harness.close()
  })

  it('cancels a pending desktop PTY wait when its multiplex slot unsubscribes', async () => {
    const { waits, waitForLeafPtyId } = pendingPtyWaits()
    const readTerminal = vi.fn().mockResolvedValue({ tail: [], truncated: false })
    const subscribeToTerminalData = vi.fn().mockReturnValue(vi.fn())
    const registerRemoteTerminalViewSubscriber = vi.fn().mockReturnValue(vi.fn())
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: noLeaf(),
      waitForLeafPtyId,
      readTerminal,
      subscribeToTerminalData,
      registerRemoteTerminalViewSubscriber
    })
    harness.subscribe(desktopSubscribeParams())
    await vi.waitFor(() => expect(waitForLeafPtyId).toHaveBeenCalled())

    harness.send(7, TerminalStreamOpcode.Unsubscribe, undefined, 2)
    waits[0]?.resolve('pty-1')
    await vi.waitFor(() =>
      expect(waits[0]?.signal?.aborted || readTerminal.mock.calls.length > 0).toBe(true)
    )

    // Why: a closed pane must not become a hidden live-output consumer when its late PTY appears.
    expect(waits[0]?.signal?.aborted).toBe(true)
    expect(readTerminal).not.toHaveBeenCalled()
    expect(subscribeToTerminalData).not.toHaveBeenCalled()
    expect(registerRemoteTerminalViewSubscriber).not.toHaveBeenCalled()
    expect(harness.handlers.has(7)).toBe(false)

    await harness.close()
  })

  it('cancels an older pending PTY wait when the same multiplex slot resubscribes', async () => {
    const { waits, waitForLeafPtyId } = pendingPtyWaits()
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: noLeaf(),
      waitForLeafPtyId
    })
    harness.subscribe(desktopSubscribeParams())
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    harness.subscribe(desktopSubscribeParams())
    await vi.waitFor(() => expect(waits).toHaveLength(2))

    expect(waits[0]?.signal?.aborted).toBe(true)
    expect(waits[1]?.signal?.aborted).toBe(false)

    harness.registry.cleanupSubscription('terminal-multiplex:conn-1')
    await vi.waitFor(() => expect(waits[1]?.signal?.aborted).toBe(true))
    await harness.dispatchPromise
  })

  it('admits 128 active streams, rejects the 129th, and reuses released capacity', async () => {
    const data = countedRegistrations()
    const view = countedRegistrations()
    const harness = await startReadyDesktop({
      subscribeToTerminalData: data.register,
      registerRemoteTerminalViewSubscriber: view.register
    })
    const limit = TERMINAL_MULTIPLEX_MAX_ACTIVE_STREAMS_PER_CONNECTION
    const sendSubscribe = (streamId: number): void =>
      harness.subscribe(
        {
          streamId,
          terminal: 'terminal-1',
          client: { id: 'desktop-1', type: 'desktop' },
          capabilities: { ackOutput: 1 }
        },
        streamId
      )
    const subscribedIds = (): number[] =>
      resultsOfType(harness.messages, 'subscribed').map((result) => result.streamId)
    for (let streamId = 1; streamId <= limit + 1; streamId += 1) {
      sendSubscribe(streamId)
    }
    await vi.waitFor(() => {
      expect(subscribedIds()).toHaveLength(limit)
      expect(subscribedIds()).toContain(44)
      expect(results(harness.messages)).toContainEqual({
        type: 'error',
        streamId: limit + 1,
        message: 'terminal_stream_limit_exceeded'
      })
      expect(results(harness.messages)).toContainEqual({ type: 'end', streamId: limit + 1 })
    })
    expect(data.live()).toBe(limit)
    expect(view.live()).toBe(limit)

    harness.send(1, TerminalStreamOpcode.Unsubscribe, undefined, limit + 2)
    await vi.waitFor(() => {
      expect(data.live()).toBe(limit - 1)
      expect(view.live()).toBe(limit - 1)
      expect(harness.handlers.has(1)).toBe(false)
    })

    const retriedStreamId = limit + 1
    sendSubscribe(retriedStreamId)
    await vi.waitFor(() => {
      expect(subscribedIds()).toContain(retriedStreamId)
      expect(
        decodeFrames(harness.binaryFrames).some(
          (frame) =>
            frame.streamId === retriedStreamId && frame.opcode === TerminalStreamOpcode.SnapshotEnd
        )
      ).toBe(true)
    })
    expect(data.live()).toBe(limit)
    expect(view.live()).toBe(limit)

    await harness.close()
    expect(data.live()).toBe(0)
    expect(view.live()).toBe(0)
  })

  it('queues PTY waits past the running cap independently from active streams', async () => {
    const activeStreamCount = 44
    const cap = TERMINAL_MULTIPLEX_MAX_PENDING_PTY_WAITS_PER_CONNECTION
    const { waits, waitForLeafPtyId } = pendingPtyWaits()
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: vi.fn((terminal: string) =>
        terminal.startsWith('pending-') ? { ptyId: null } : { ptyId: `pty-${terminal}` }
      ),
      waitForLeafPtyId
    })
    const sendSubscribe = (streamId: number, terminal: string): void =>
      harness.subscribe(
        {
          streamId,
          terminal,
          client: { id: 'desktop-1', type: 'desktop' },
          capabilities: { ackOutput: 1 }
        },
        streamId
      )

    for (let streamId = 1; streamId <= activeStreamCount; streamId += 1) {
      sendSubscribe(streamId, `active-${streamId}`)
    }
    await vi.waitFor(() =>
      expect(resultsOfType(harness.messages, 'subscribed')).toHaveLength(activeStreamCount)
    )
    for (let offset = 1; offset <= cap + 1; offset += 1) {
      sendSubscribe(activeStreamCount + offset, `pending-${offset}`)
    }

    await vi.waitFor(() => expect(waits).toHaveLength(cap))
    // Why: the wait past the running cap queues instead of failing the restore (STA-2886).
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(waits).toHaveLength(cap)

    waits[0]?.resolve('pty-pending-1')
    await vi.waitFor(() => expect(waits).toHaveLength(cap + 1))
    for (const [index, wait] of waits.entries()) {
      wait.resolve(`pty-pending-${index + 1}`)
    }
    await vi.waitFor(() => {
      expect(resultsOfType(harness.messages, 'subscribed')).toHaveLength(
        activeStreamCount + cap + 1
      )
      expect(
        resultsOfType(harness.messages, 'error').filter(
          (result) => result.message === 'terminal_stream_limit_exceeded'
        )
      ).toHaveLength(0)
    })

    await harness.close()
  })

  it("still reports no_connected_pty when a desktop multiplex subscriber's PTY never appears", async () => {
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: noLeaf(),
      waitForLeafPtyId: vi.fn().mockRejectedValue(new Error('timeout'))
    })
    harness.subscribe(desktopSubscribeParams())
    await vi.waitFor(() =>
      expect(sentOpcodes(harness.binaryFrames)).toContain(TerminalStreamOpcode.Error)
    )
    expect(errorTexts(harness.binaryFrames)[0]).toBe('no_connected_pty')

    await harness.close()
  })

  it('does not wait when a desktop multiplex subscriber already has a PTY', async () => {
    const harness = await startReadyDesktop({
      requestRendererTerminalTabMount: vi.fn(),
      waitForLeafPtyId: vi.fn()
    })
    harness.subscribe(desktopSubscribeParams())
    await harness.subscribed()

    expect(harness.runtime.waitForLeafPtyId).not.toHaveBeenCalled()
    expect(harness.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()

    await harness.close()
  })

  it('preserves clientless multiplex subscriptions without a PTY wait', async () => {
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: noLeaf(),
      requestRendererTerminalTabMount: vi.fn(),
      waitForLeafPtyId: vi.fn()
    })
    harness.subscribe({ streamId: 7, terminal: 'terminal-1' })
    await vi.waitFor(() =>
      expect(sentOpcodes(harness.binaryFrames)).toContain(TerminalStreamOpcode.Error)
    )

    expect(harness.runtime.waitForLeafPtyId).not.toHaveBeenCalled()
    expect(harness.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(errorTexts(harness.binaryFrames)[0]).toBe('no_connected_pty')

    await harness.close()
  })

  it('preserves clientless legacy subscriptions without a PTY wait or mount', async () => {
    const { runtime } = stubSubscribeRuntime({
      resolveLeafForHandle: noLeaf(),
      waitForLeafPtyId: vi.fn(),
      readTerminal: vi.fn().mockResolvedValue({ tail: ['scrollback'], truncated: false })
    })
    const stream = startSubscribe(runtime, { terminal: 'terminal-1' })
    await stream.done

    expect(runtime.waitForLeafPtyId).not.toHaveBeenCalled()
    expect(runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(resultTypes(stream.messages)).toEqual(['subscribed', 'end'])
  })

  it('waits for a desktop legacy subscriber PTY before the scrollback-only fallback', async () => {
    const { runtime } = stubSubscribeRuntime({
      resolveLeafForHandle: noLeaf(),
      waitForLeafPtyId: vi.fn().mockRejectedValue(new Error('timeout')),
      requestRendererTerminalTabMount: vi.fn().mockReturnValue(true),
      readTerminal: vi.fn().mockResolvedValue({ tail: ['scrollback'], truncated: false })
    })
    const stream = startSubscribe(runtime, {
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' }
    })
    await stream.done

    // Widened gate: a desktop client must mount + await its late PTY, not skip
    // straight to the bare scrollback path the way it did under the mobile-only gate.
    expect(runtime.requestRendererTerminalTabMount).toHaveBeenCalledWith('terminal-1')
    expect(runtime.waitForLeafPtyId).toHaveBeenCalledWith(
      'terminal-1',
      10_000,
      expect.any(AbortSignal)
    )
    expect(resultTypes(stream.messages)).toEqual(['subscribed', 'end'])
  })
})

describe('terminal multiplex PTY wait queue', () => {
  const cap = TERMINAL_MULTIPLEX_MAX_PENDING_PTY_WAITS_PER_CONNECTION

  async function startPendingPtyHarness() {
    const { waits, waitForLeafPtyId } = pendingPtyWaits()
    const requestRendererTerminalTabMount = vi.fn()
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: noLeaf(),
      requestRendererTerminalTabMount,
      waitForLeafPtyId
    })
    const subscribe = (streamId: number): void =>
      harness.subscribe(
        {
          streamId,
          terminal: `pane-${streamId}`,
          client: { id: 'desktop-1', type: 'desktop' },
          capabilities: { ackOutput: 1 }
        },
        streamId
      )
    const waitFor = (terminal: string) => waits.find((wait) => wait.handle === terminal)
    return { harness, waits, waitFor, requestRendererTerminalTabMount, subscribe }
  }

  it('rejects only past the queue bound and admits queued waits in order', async () => {
    const { harness, waits, waitFor, requestRendererTerminalTabMount, subscribe } =
      await startPendingPtyHarness()
    const total = cap + TERMINAL_MULTIPLEX_MAX_QUEUED_PTY_WAITS_PER_CONNECTION
    for (let streamId = 1; streamId <= total + 1; streamId += 1) {
      subscribe(streamId)
    }
    await vi.waitFor(() =>
      expect(results(harness.messages)).toContainEqual({
        type: 'error',
        streamId: total + 1,
        message: 'terminal_stream_limit_exceeded'
      })
    )
    expect(
      resultsOfType(harness.messages, 'error').filter(
        (r) => r.message === 'terminal_stream_limit_exceeded'
      )
    ).toHaveLength(1)
    await vi.waitFor(() => expect(waits).toHaveLength(cap))
    // Why: a queued pane's mount is part of its paced admission, not fired at subscribe.
    expect(requestRendererTerminalTabMount).toHaveBeenCalledTimes(cap)

    waitFor('pane-1')?.resolve('pty-1')
    const next = `pane-${cap + 1}`
    await vi.waitFor(() => expect(waitFor(next)).toBeDefined())
    await vi.waitFor(() =>
      expect(results(harness.messages)).toContainEqual(
        expect.objectContaining({ type: 'subscribed', streamId: 1 })
      )
    )

    harness.registry.cleanupSubscription('terminal-multiplex:conn-1')
    await vi.waitFor(() => expect(waitFor(next)?.signal?.aborted).toBe(true))
    await harness.dispatchPromise
  })

  it('drops a queued wait on unsubscribe without spending a running slot', async () => {
    const { harness, waits, waitFor, subscribe } = await startPendingPtyHarness()
    for (let streamId = 1; streamId <= cap + 2; streamId += 1) {
      subscribe(streamId)
    }
    await vi.waitFor(() => expect(waits).toHaveLength(cap))

    harness.send(cap + 1, TerminalStreamOpcode.Unsubscribe, undefined, cap + 1)
    waitFor('pane-1')?.resolve('pty-1')

    await vi.waitFor(() => expect(waitFor(`pane-${cap + 2}`)).toBeDefined())
    expect(waitFor(`pane-${cap + 1}`)).toBeUndefined()

    await harness.close()
  })
})

describe('createMultiplexPtyWaitAdmission', () => {
  it('admits FIFO, skips aborted waiters, and reports room against both bounds', async () => {
    const admission = createMultiplexPtyWaitAdmission(1, 2)
    const first = await admission.acquire(new AbortController().signal)
    expect(first).toBe(true)

    const aborted = new AbortController()
    const second = admission.acquire(aborted.signal)
    const third = admission.acquire(new AbortController().signal)
    expect(admission.hasRoom()).toBe(false)

    aborted.abort()
    await expect(second).resolves.toBe(false)
    expect(admission.hasRoom()).toBe(true)

    admission.release()
    await expect(third).resolves.toBe(true)
  })
})

describe('terminal multiplex RPC slot ownership', () => {
  it('keeps view-subscriber releases balanced when a same-streamId subscribe overwrites a blocked one', async () => {
    // Why: a leaked registration permanently suppresses the model query
    // responder (terminal-query-authority.md) — the count must return to 0.
    const view = countedRegistrations()
    let leafResolved = false
    const firstWait = deferred<string>()
    // Why: the multiplex subscribe path resolves via resolveLiveLeafForHandle
    // (#7718); null makes subscribe A block in waitForLeafPtyId until B resolves.
    const resolveLeaf = (): { ptyId: string | null } =>
      leafResolved ? { ptyId: 'pty-1' } : { ptyId: null }
    const harness = await startReadyDesktop({
      resolveLeafForHandle: vi.fn(resolveLeaf),
      resolveLiveLeafForHandle: vi.fn(resolveLeaf),
      waitForLeafPtyId: vi.fn(() => firstWait.promise),
      registerRemoteTerminalViewSubscriber: view.register,
      handleMobileSubscribe: vi.fn().mockResolvedValue(undefined),
      handleMobileUnsubscribe: vi.fn()
    })
    // Subscribe A blocks in waitForLeafPtyId; subscribe B (same streamId)
    // then resolves the leaf directly and fully registers.
    harness.subscribe(phoneSubscribe(7))
    await vi.waitFor(() => expect(harness.runtime.waitForLeafPtyId).toHaveBeenCalled())
    leafResolved = true
    harness.subscribe(phoneSubscribe(7))
    await vi.waitFor(() => expect(resultsOfType(harness.messages, 'subscribed')).toHaveLength(1))

    // A resumes and takes the slot; B's registration must be released, not
    // orphaned by the overwrite.
    firstWait.resolve('pty-1')
    await vi.waitFor(() => expect(resultsOfType(harness.messages, 'subscribed')).toHaveLength(2))
    harness.send(7, TerminalStreamOpcode.Unsubscribe, undefined, 2)

    expect(view.live()).toBe(0)
    await harness.close()
  })

  it('keeps an evicted subscribe error from detaching the successor stream', async () => {
    const view = countedRegistrations()
    const mobileSubscribes: ReturnType<typeof deferred<boolean>>[] = []
    const harness = await startReadyDesktop({
      registerRemoteTerminalViewSubscriber: view.register,
      handleMobileSubscribe: vi.fn(() => {
        const pending = deferred<boolean>()
        mobileSubscribes.push(pending)
        return pending.promise
      }),
      handleMobileUnsubscribe: vi.fn()
    })
    // A registers, then blocks in handleMobileSubscribe. B (same streamId)
    // evicts A on arrival and completes its own registration.
    harness.subscribe(phoneSubscribe(9))
    await vi.waitFor(() => expect(mobileSubscribes).toHaveLength(1))
    harness.subscribe(phoneSubscribe(9))
    await vi.waitFor(() => expect(mobileSubscribes).toHaveLength(2))
    mobileSubscribes[1]!.resolve(true)
    await vi.waitFor(() => expect(resultsOfType(harness.messages, 'subscribed')).toHaveLength(1))
    expect(view.live()).toBe(1)

    // A's pending await now rejects. The evicted stream must not detach the
    // successor that owns the slot.
    mobileSubscribes[0]!.reject(new Error('mobile_subscribe_failed'))
    await Promise.resolve()
    await Promise.resolve()
    expect(view.live()).toBe(1)

    await harness.close()
    expect(view.live()).toBe(0)
  })

  it('rejects a stale terminal handle with terminal_handle_stale instead of binding the wrong PTY', async () => {
    // Why: after a reconnect a client can resubscribe with a handle whose
    // pane now hosts a different PTY. Binding the stream anyway would mirror
    // (and type into) the wrong terminal (#7718); the client recovers from
    // terminal_handle_stale by re-deriving the handle from the next snapshot.
    const harness = await startReadyDesktop({
      resolveLiveLeafForHandle: vi.fn(() => {
        throw new Error('terminal_handle_stale')
      })
    })
    harness.subscribe({
      streamId: 9,
      terminal: 'stale-terminal',
      client: { id: 'desktop-1', type: 'desktop' }
    })
    await vi.waitFor(() =>
      expect(resultsOfType(harness.messages, 'end').some((result) => result.streamId === 9)).toBe(
        true
      )
    )

    expect(errorTexts(harness.binaryFrames)[0]).toBe('terminal_handle_stale')
    // The stream must never have bound to any PTY.
    expect(harness.runtime.subscribeToTerminalData).not.toHaveBeenCalled()
    await harness.close()
  })
})
