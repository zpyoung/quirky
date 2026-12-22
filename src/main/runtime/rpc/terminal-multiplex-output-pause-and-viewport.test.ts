import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { RuntimeTerminalViewSubscribers } from '../runtime-terminal-view-subscribers'
import { TerminalStreamOpcode } from '../../../shared/terminal-stream-protocol'
import {
  TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES,
  TERMINAL_STREAM_CHUNK_BYTES
} from '../../../shared/terminal-multiplex-flow-control'
import {
  SET_OUTPUT_PAUSED_OPCODE,
  deferred,
  desktopSubscribeParams,
  frameTexts,
  framesOf,
  heldSnapshots,
  outputText,
  resultsOfType,
  snapshotStart,
  snapshotText,
  startMultiplex,
  waitForResult,
  type DataListener,
  type MultiplexHarness
} from './terminal-multiplex-test-harness'
import { startSubscribe, stubSubscribeRuntime } from './terminal-subscribe-fixture'

type ResizeListener = (event: {
  cols: number
  rows: number
  displayMode: string
  reason: string
  seq?: number
}) => void
type Snapshot = { data: string; cols: number; rows: number }

afterEach(() => {
  vi.useRealTimers()
})

const setPausedOn = (harness: MultiplexHarness, streamId: number, paused: boolean, seq: number) =>
  harness.send(streamId, SET_OUTPUT_PAUSED_OPCODE, { paused }, seq)

/** Pause-capable desktop streams all read the same pty, so listeners are collected per subscribe. */
function startWithListeners(overrides: Partial<QuirkyRuntimeService> = {}) {
  const listeners: DataListener[] = []
  const harness = startMultiplex({
    subscribeToTerminalData: vi.fn((_ptyId: string, listener: DataListener) => {
      listeners.push(listener)
      return vi.fn()
    }),
    ...overrides
  })
  return { harness, listeners }
}

async function subscribePausable(
  capabilities: Record<string, 1>,
  answerYieldedTerminalQueries = vi.fn()
) {
  const viewSubscribers = new RuntimeTerminalViewSubscribers({
    notifyPresenceChanged: () => {},
    hasMobileSubscribers: () => false,
    ensureProviderAttach: () => {}
  })
  const { harness, listeners } = startWithListeners({
    registerRemoteTerminalViewSubscriber: (ptyId, isOutputPaused) =>
      viewSubscribers.registerRemote(ptyId, isOutputPaused),
    isSoleRemoteTerminalQueryOwner: (ptyId) =>
      viewSubscribers.remoteReceivingOutputCount(ptyId) === 1,
    answerYieldedTerminalQueries
  })
  harness.subscribe({
    streamId: 1,
    terminal: 'terminal-1',
    client: { id: 'desktop-1', type: 'desktop' },
    capabilities
  })
  await harness.subscribed()
  let seq = 0
  let frameSeq = 10
  return {
    subscribed: resultsOfType(harness.messages, 'subscribed')[0],
    setPaused: (paused: boolean): void => setPausedOn(harness, 1, paused, frameSeq++),
    emitOutput: (text: string): void => {
      seq += text.length
      listeners[0]?.(text, { seq, rawLength: text.length })
    },
    dropNotices: (): number =>
      framesOf(harness.binaryFrames, TerminalStreamOpcode.PausedOutputDropped).length,
    outputText: (): string => outputText(harness.binaryFrames),
    remoteViewHoldsAuthority: (): boolean => viewSubscribers.hasRemoteReceivingOutput('pty-1'),
    viewSubscribers,
    close: harness.close
  }
}

describe('terminal multiplex RPC', () => {
  it('withholds sustained output from multiple paused desktop streams', async () => {
    const { harness, listeners } = startWithListeners({
      serializeAuthoritativeTerminalBuffer: vi.fn().mockResolvedValue({
        data: 'authoritative hidden snapshot',
        cols: 120,
        rows: 40,
        seq: 7,
        source: 'headless'
      })
    })
    for (const streamId of [1, 2, 3]) {
      harness.subscribe(
        {
          streamId,
          terminal: `terminal-${streamId}`,
          client: { id: `desktop-${streamId}`, type: 'desktop' },
          capabilities: { ackOutput: 1, outputPause: 1 }
        },
        streamId
      )
    }
    await harness.subscribed(3)
    const subscribed = resultsOfType(harness.messages, 'subscribed')
    expect(subscribed.map((event) => event.capabilities?.outputPause)).toEqual([1, 1, 1])
    for (const streamId of [1, 2, 3]) {
      setPausedOn(harness, streamId, true, 10)
    }
    harness.binaryFrames.splice(0)
    const chunk = 'x'.repeat(64 * 1024)
    for (let turn = 0; turn < 8; turn += 1) {
      for (const listener of listeners) {
        listener(chunk, { seq: (turn + 1) * chunk.length, rawLength: chunk.length })
      }
    }
    expect(framesOf(harness.binaryFrames, TerminalStreamOpcode.Output)).toEqual([])
    setPausedOn(harness, 1, false, 11)
    listeners[0]?.('VISIBLE_MARKER', { seq: 8 * chunk.length + 14, rawLength: 14 })
    listeners[0]?.('y'.repeat(64 * 1024), {
      seq: 9 * chunk.length + 14,
      rawLength: 64 * 1024
    })
    expect(outputText(harness.binaryFrames)).toContain('VISIBLE_MARKER')

    await harness.close()
    expect(harness.handlers.size).toBe(0)
  })

  it('keeps output flowing when an older client does not negotiate pause', async () => {
    const { harness, listeners } = startWithListeners()
    harness.subscribe({
      streamId: 1,
      terminal: 'terminal-legacy-client',
      client: { id: 'desktop-legacy', type: 'desktop' },
      capabilities: { ackOutput: 1 }
    })
    await harness.subscribed()
    const [subscribed] = resultsOfType(harness.messages, 'subscribed')
    expect(subscribed).toMatchObject({ type: 'subscribed', streamId: 1 })
    expect(subscribed.capabilities?.outputPause).toBeUndefined()
    setPausedOn(harness, 1, true, 2)
    harness.binaryFrames.splice(0)
    listeners[0]?.('LEGACY_VISIBLE'.padEnd(64 * 1024, 'x'), {
      seq: 64 * 1024,
      rawLength: 64 * 1024
    })
    expect(outputText(harness.binaryFrames)).toContain('LEGACY_VISIBLE')

    await harness.close()
  })

  it('drops stale mobile resize re-stream completions for multiplex streams', async () => {
    let resizeListener: ResizeListener | undefined
    const held = heldSnapshots<Snapshot>()
    held.serialize.mockResolvedValueOnce({ data: 'initial', cols: 80, rows: 24 })
    const write = vi.fn()
    const commit = vi.fn().mockResolvedValue(undefined)
    const beginMobileInputFloor = vi.fn(() => ({ commit, rollback: vi.fn() }))
    const harness = startMultiplex({
      serializeTerminalBuffer: held.serialize,
      getTerminalSize: vi.fn().mockReturnValue({ cols: 80, rows: 24 }),
      isTerminalAlternateScreen: vi.fn().mockReturnValue(false),
      handleMobileSubscribe: vi.fn().mockResolvedValue(undefined),
      handleMobileUnsubscribe: vi.fn(),
      subscribeToTerminalResize: vi.fn((_, listener) => {
        resizeListener = listener
        return vi.fn()
      }),
      sendTerminal: vi.fn().mockImplementation(async (_handle, _action, options) => {
        options.reserveWrite('pty-1')
        write()
        await options.afterWrite('pty-1')
        return { accepted: true }
      }),
      beginMobileInputFloor,
      updateMobileViewport: vi.fn().mockResolvedValue({ updated: false, applied: false })
    })
    await harness.ready()

    harness.subscribe({
      streamId: 5,
      terminal: 'terminal-1',
      client: { id: 'phone-1', type: 'mobile' }
    })
    await vi.waitFor(() => expect(resizeListener).toBeDefined())
    harness.send(5, TerminalStreamOpcode.Resize, { cols: 90, rows: 24 }, 2)
    await vi.waitFor(() => expect(harness.runtime.updateMobileViewport).toHaveBeenCalled())
    harness.send(5, TerminalStreamOpcode.Input, 'x', 3)
    await vi.waitFor(() =>
      expect(harness.runtime.sendTerminal).toHaveBeenCalledWith(
        'terminal-1',
        { text: 'x', enter: false, interrupt: false },
        {
          inputKind: 'driving',
          reserveWrite: expect.any(Function),
          afterWrite: expect.any(Function)
        }
      )
    )
    expect(beginMobileInputFloor.mock.invocationCallOrder[0]).toBeLessThan(
      write.mock.invocationCallOrder[0]!
    )
    expect(write.mock.invocationCallOrder[0]).toBeLessThan(commit.mock.invocationCallOrder[0]!)
    harness.binaryFrames.splice(0)
    resizeListener?.({ cols: 90, rows: 24, displayMode: 'auto', reason: 'apply-layout', seq: 2 })
    resizeListener?.({ cols: 100, rows: 24, displayMode: 'auto', reason: 'apply-layout', seq: 3 })

    await vi.waitFor(() => expect(held.pending).toHaveLength(2))
    held.pending[1]?.({ data: 'newer', cols: 100, rows: 24 })
    await vi.waitFor(() => expect(snapshotText(harness.binaryFrames)).toBe('newer'))
    held.pending[0]?.({ data: 'older', cols: 90, rows: 24 })
    await Promise.resolve()
    await Promise.resolve()

    expect(frameTexts(harness.binaryFrames, TerminalStreamOpcode.SnapshotChunk)).toEqual(['newer'])
    await harness.close()
  })

  it('owns and releases a viewport floor for legacy JSON desktop streams', async () => {
    const { runtime } = stubSubscribeRuntime({
      serializeTerminalBuffer: vi.fn().mockResolvedValue(null),
      getTerminalSize: vi.fn().mockReturnValue({ cols: 120, rows: 40 }),
      updateRemoteDesktopViewer: vi.fn().mockResolvedValue(true),
      unregisterRemoteDesktopViewer: vi.fn().mockResolvedValue(true)
    })
    const stream = startSubscribe(
      runtime,
      {
        terminal: 'terminal-1',
        client: { id: 'desktop-json-1', type: 'desktop' },
        viewport: { cols: 88, rows: 30 }
      },
      { connectionId: 'conn-json-1' }
    )

    await waitForResult(stream.messages, 'scrollback')
    const subscriptionKey = vi.mocked(runtime.updateRemoteDesktopViewer).mock.calls[0]?.[1]
    expect(runtime.updateRemoteDesktopViewer).toHaveBeenCalledWith(
      'pty-1',
      expect.stringMatching(/^json:/),
      'desktop-json-1',
      88,
      30,
      true
    )

    runtime.cleanupSubscription('terminal-1:desktop-json-1')
    await stream.done

    expect(runtime.unregisterRemoteDesktopViewer).toHaveBeenCalledWith('pty-1', subscriptionKey)
  })

  it('emits initial desktop fit events after the first multiplex snapshot', async () => {
    const trace: string[] = []
    let fitListener: ((event: { mode: string; cols: number; rows: number }) => void) | undefined
    let driverListener: ((driver: unknown) => void) | undefined
    const harness = startMultiplex(
      {
        readTerminal: vi.fn(async () => {
          fitListener?.({ mode: 'desktop-fit', cols: 100, rows: 30 })
          driverListener?.({ kind: 'transition-during-snapshot' })
          return { tail: [], truncated: false } as unknown as Awaited<
            ReturnType<QuirkyRuntimeService['readTerminal']>
          >
        }),
        subscribeToFitOverrideChanges: vi.fn((_ptyId, listener) => {
          fitListener = listener
          return vi.fn()
        }),
        subscribeToDriverChanges: vi.fn((_ptyId, listener) => {
          driverListener = listener
          return vi.fn()
        })
      },
      { trace }
    )
    await harness.ready()
    harness.subscribe(desktopSubscribeParams())

    await vi.waitFor(() => expect(trace).toContain('driver-changed'))

    expect(trace).toContain('snapshot')
    expect(trace.lastIndexOf('snapshot')).toBeLessThan(trace.indexOf('fit-override-changed'))
    expect(trace.lastIndexOf('snapshot')).toBeLessThan(trace.indexOf('driver-changed'))
    await harness.close()
  })
})

describe('terminal multiplex paused-output drop notice', () => {
  const noticeCapabilities = { ackOutput: 1, outputPause: 1, outputPauseDropNotice: 1 } as const

  const fillAckWindow = (host: { emitOutput: (text: string) => void }): void => {
    for (let i = 0; i <= TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES / (64 * 1024); i++) {
      host.emitOutput('x'.repeat(64 * 1024))
    }
  }

  it('announces a pause only when it actually discarded output', async () => {
    const host = await subscribePausable(noticeCapabilities)
    expect(host.subscribed.capabilities).toMatchObject({ outputPause: 1, outputPauseDropNotice: 1 })

    host.setPaused(true)
    host.setPaused(false)
    expect(host.dropNotices()).toBe(0)

    host.setPaused(true)
    host.emitOutput('hidden-1')
    host.emitOutput('hidden-2')
    expect(host.dropNotices()).toBe(1)
    host.setPaused(false)
    host.emitOutput('visible')
    expect(host.dropNotices()).toBe(1)

    // Each pause reports independently.
    host.setPaused(true)
    host.emitOutput('hidden-3')
    expect(host.dropNotices()).toBe(2)
    await host.close()
  })

  // #32944: main yielded the batched bytes' replies to this view, so a DA1 dropped here went unanswered.
  it('delivers output still batched when the pause lands', async () => {
    const host = await subscribePausable(noticeCapabilities)
    host.emitOutput('batched-before-pause\x1b[c')
    host.setPaused(true)
    expect(host.outputText()).toContain('batched-before-pause\x1b[c')
    expect(host.dropNotices()).toBe(0)
    await host.close()
  })

  // #32944: output parked behind a full ACK window is discarded on pause; main must answer its queries.
  it('hands queries in discarded ACK-pending output back to main', async () => {
    const answerYieldedTerminalQueries = vi.fn()
    const host = await subscribePausable(noticeCapabilities, answerYieldedTerminalQueries)
    fillAckWindow(host)
    host.emitOutput('prompt\x1b[')
    host.emitOutput('c')
    host.setPaused(true)
    expect(host.outputText()).not.toContain('\x1b[c')
    expect(answerYieldedTerminalQueries).toHaveBeenCalledWith('pty-1', '\x1b[c')
    await host.close()
  })

  it('does not re-answer a query whose sub-frame of a large event was delivered', async () => {
    const answerYieldedTerminalQueries = vi.fn()
    const host = await subscribePausable(noticeCapabilities, answerYieldedTerminalQueries)
    for (let i = 1; i < TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES / (64 * 1024); i++) {
      host.emitOutput('x'.repeat(64 * 1024))
    }
    host.emitOutput(`prompt\x1b[c${'y'.repeat(2 * TERMINAL_STREAM_CHUNK_BYTES)}`)
    host.setPaused(true)
    expect(host.outputText()).toContain('prompt\x1b[c')
    expect(answerYieldedTerminalQueries).not.toHaveBeenCalled()
    await host.close()
  })

  it('leaves a query to the other view that also received it at ingestion', async () => {
    const answerYieldedTerminalQueries = vi.fn()
    const host = await subscribePausable(noticeCapabilities, answerYieldedTerminalQueries)
    const releaseOtherView = host.viewSubscribers.registerRemote('pty-1', () => false)
    fillAckWindow(host)
    host.emitOutput('prompt\x1b[c')
    releaseOtherView()
    host.setPaused(true)
    await host.close()
    expect(answerYieldedTerminalQueries).not.toHaveBeenCalled()
  })

  // #32944: the dropped output can carry a query, so main must answer it while this view is paused.
  it('yields query authority while paused and takes it back on resume and close', async () => {
    const host = await subscribePausable(noticeCapabilities)
    expect(host.remoteViewHoldsAuthority()).toBe(true)
    host.setPaused(true)
    expect(host.remoteViewHoldsAuthority()).toBe(false)
    host.setPaused(false)
    expect(host.remoteViewHoldsAuthority()).toBe(true)
    host.setPaused(true)
    await host.close()
    expect(host.remoteViewHoldsAuthority()).toBe(false)
  })

  it('never sends the frame to a client that did not negotiate it', async () => {
    const host = await subscribePausable({ ackOutput: 1, outputPause: 1 })
    expect(host.subscribed.capabilities?.outputPauseDropNotice).toBeUndefined()
    host.setPaused(true)
    host.emitOutput('hidden')
    host.setPaused(false)
    expect(host.dropNotices()).toBe(0)
    await host.close()
  })
})

describe('terminal multiplex desktop viewport routing', () => {
  const expectViewer = (
    harness: MultiplexHarness,
    cols: number,
    rows: number,
    claim: boolean
  ): Promise<void> =>
    vi.waitFor(() =>
      expect(harness.runtime.updateRemoteDesktopViewer).toHaveBeenLastCalledWith(
        'pty-1',
        'multiplex:conn-1:5',
        'desktop-1',
        cols,
        rows,
        claim
      )
    )

  const claimResizeInput = (harness: MultiplexHarness, seq: number, input: string): void => {
    harness.send(5, TerminalStreamOpcode.ClaimViewport, { cols: 88, rows: 28 }, seq)
    harness.send(5, TerminalStreamOpcode.Resize, { cols: 88, rows: 28 }, seq + 1)
    harness.send(5, TerminalStreamOpcode.Input, input, seq + 2)
  }

  it('multiplexes terminal streams and routes desktop resize to the source PTY', async () => {
    vi.useFakeTimers()
    const harness = startMultiplex({
      serializeAuthoritativeTerminalBuffer: vi.fn().mockResolvedValue({
        data: 'authoritative snapshot',
        cols: 120,
        rows: 40
      })
    })
    const { runtime, messages, binaryFrames, handlers } = harness
    await harness.ready()
    expect(handlers.has(0)).toBe(true)

    harness.subscribe({
      streamId: 5,
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' },
      viewport: { cols: 300, rows: 150 },
      capabilities: { desktopViewportClaims: 1 }
    })
    await harness.subscribed()
    expect(messages.map((msg) => JSON.parse(msg).result)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'fit-override-changed',
          streamId: 5,
          mode: 'desktop-fit'
        }),
        expect.objectContaining({
          type: 'driver-changed',
          streamId: 5,
          driver: { kind: 'idle' }
        })
      ])
    )
    expect(runtime.updateRemoteDesktopViewer).toHaveBeenCalledWith(
      'pty-1',
      'multiplex:conn-1:5',
      'desktop-1',
      300,
      150,
      false
    )
    expect(handlers.has(5)).toBe(true)

    const claim = deferred<boolean>()
    vi.mocked(runtime.updateRemoteDesktopViewer).mockImplementationOnce(() => claim.promise)
    harness.send(5, TerminalStreamOpcode.ClaimViewport, { cols: 96, rows: 32 }, 0)
    await expectViewer(harness, 96, 32, true)
    harness.send(5, TerminalStreamOpcode.Resize, { cols: 96, rows: 32 }, 1)
    harness.send(5, TerminalStreamOpcode.Input, 'ls\r', 2)
    expect(runtime.sendTerminal).not.toHaveBeenCalled()
    expect(runtime.updateRemoteDesktopViewer).not.toHaveBeenLastCalledWith(
      'pty-1',
      'multiplex:conn-1:5',
      'desktop-1',
      96,
      32,
      false
    )
    claim.resolve(true)
    await expectViewer(harness, 96, 32, false)
    await vi.waitFor(() =>
      expect(runtime.sendTerminal).toHaveBeenCalledWith(
        'terminal-1',
        { text: 'ls\r', enter: false, interrupt: false },
        { inputKind: 'driving' }
      )
    )
    const sentAfterSuccessfulClaim = vi.mocked(runtime.sendTerminal).mock.calls.length
    vi.mocked(runtime.updateRemoteDesktopViewer).mockResolvedValueOnce(false)
    claimResizeInput(harness, 3, 'blocked')
    await expectViewer(harness, 88, 28, false)
    expect(runtime.sendTerminal).toHaveBeenCalledTimes(sentAfterSuccessfulClaim)
    claimResizeInput(harness, 6, 'retry')
    await vi.waitFor(() =>
      expect(runtime.sendTerminal).toHaveBeenLastCalledWith(
        'terminal-1',
        { text: 'retry', enter: false, interrupt: false },
        { inputKind: 'driving' }
      )
    )

    harness.emit('a')
    harness.emit('b')
    await vi.runOnlyPendingTimersAsync()
    const outputFrames = framesOf(binaryFrames, TerminalStreamOpcode.Output)
    expect(outputFrames).toHaveLength(1)
    expect(outputFrames[0]?.streamId).toBe(5)
    expect(outputText(binaryFrames)).toBe('ab')

    harness.send(5, TerminalStreamOpcode.Resize, { cols: 100, rows: 30 }, 3)
    await expectViewer(harness, 100, 30, false)
    expect(snapshotStart(binaryFrames)).toMatchObject({ cols: 120, rows: 40 })

    const frameCountBeforeSnapshotRequest = binaryFrames.length
    const requested = () => binaryFrames.slice(frameCountBeforeSnapshotRequest)
    harness.send(5, TerminalStreamOpcode.SnapshotRequest, { requestId: 7, scrollbackRows: 5000 }, 4)
    await vi.waitFor(() =>
      expect(framesOf(requested(), TerminalStreamOpcode.SnapshotEnd)).not.toEqual([])
    )
    expect(snapshotStart(requested())).toMatchObject({ requestId: 7 })
    // Desktop initial snapshots carry history, not just the screen (#20158).
    expect(runtime.serializeTerminalBuffer).toHaveBeenCalledWith('pty-1', { scrollbackRows: 1000 })
    expect(runtime.serializeAuthoritativeTerminalBuffer).toHaveBeenLastCalledWith('pty-1', {
      scrollbackRows: 5000
    })
    expect(snapshotText(requested())).toBe('authoritative snapshot')

    // A viewport-less stream is passive: it must neither register nor later
    // release the active stream's width floor when the connection closes.
    harness.subscribe(
      { streamId: 6, terminal: 'terminal-1', client: { id: 'desktop-1', type: 'desktop' } },
      5
    )
    const subscribedStream = (streamId: number) =>
      vi.waitFor(() =>
        expect(
          resultsOfType(messages, 'subscribed').some((result) => result.streamId === streamId)
        ).toBe(true)
      )
    await subscribedStream(6)

    // A second active floor on the same PTY is released in the same batch,
    // keeping connection teardown to one registry recomputation per PTY.
    harness.subscribe(
      {
        streamId: 7,
        terminal: 'terminal-1',
        client: { id: 'desktop-2', type: 'desktop' },
        viewport: { cols: 90, rows: 30 }
      },
      6
    )
    await subscribedStream(7)

    await harness.close()
    expect(runtime.unregisterRemoteDesktopViewer).not.toHaveBeenCalled()
    expect(runtime.unregisterRemoteDesktopViewers).toHaveBeenCalledTimes(1)
    expect(runtime.unregisterRemoteDesktopViewers).toHaveBeenCalledWith('pty-1', [
      'multiplex:conn-1:5',
      'multiplex:conn-1:7'
    ])
  })

  it('applies a viewer resize parked during a snapshot-request buffering window', async () => {
    vi.useFakeTimers()
    const harness = startMultiplex({}, { connectionId: 'conn-snap' })
    await harness.ready()
    harness.subscribe({
      streamId: 9,
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' },
      viewport: { cols: 300, rows: 150 },
      capabilities: { desktopViewportClaims: 1 }
    })
    await harness.subscribed()
    // Ignore the subscribe-time floor registration; assert only the drained one.
    vi.mocked(harness.runtime.updateRemoteDesktopViewer).mockClear()

    // A snapshot request opens the buffering window synchronously (buffering
    // is set before the first await inside the handler)...
    harness.send(9, TerminalStreamOpcode.SnapshotRequest, { requestId: 3, scrollbackRows: 1000 }, 2)
    // ...so a resize arriving now is PARKED, not applied inline.
    harness.send(9, TerminalStreamOpcode.Resize, { cols: 88, rows: 33 }, 3)
    expect(harness.runtime.updateRemoteDesktopViewer).not.toHaveBeenCalled()

    // Once the snapshot completes and buffering clears, the parked resize is
    // drained (previously it was silently dropped until the next resize).
    await vi.waitFor(() =>
      expect(harness.runtime.updateRemoteDesktopViewer).toHaveBeenCalledWith(
        'pty-1',
        'multiplex:conn-snap:9',
        'desktop-1',
        88,
        33,
        false
      )
    )

    await harness.close()
  })

  it('emits a resize drained after the initial snapshot', async () => {
    const snapshot = deferred<Snapshot>()
    let resizeListener: ResizeListener | undefined
    const updateRemoteDesktopViewer = vi.fn(
      async (_ptyId: string, _key: string, _clientId: string, cols: number, rows: number) => {
        if (updateRemoteDesktopViewer.mock.calls.length > 1) {
          resizeListener?.({ cols, rows, displayMode: 'desktop', reason: 'apply-layout', seq: 2 })
        }
        return true
      }
    )
    const harness = startMultiplex({
      updateRemoteDesktopViewer,
      serializeTerminalBuffer: vi.fn(() => snapshot.promise),
      getTerminalSize: vi.fn().mockReturnValue({ cols: 80, rows: 24 }),
      subscribeToTerminalResize: vi.fn((_ptyId, listener) => {
        resizeListener = listener
        return vi.fn()
      })
    })
    await harness.ready()
    harness.subscribe({
      streamId: 9,
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' },
      viewport: { cols: 80, rows: 24 }
    })
    await vi.waitFor(() => expect(harness.runtime.serializeTerminalBuffer).toHaveBeenCalled())
    harness.send(9, TerminalStreamOpcode.Resize, { cols: 132, rows: 43 }, 2)
    expect(updateRemoteDesktopViewer).toHaveBeenCalledTimes(1)

    snapshot.resolve({ data: 'snapshot', cols: 80, rows: 24 })
    await vi.waitFor(() =>
      expect(framesOf(harness.binaryFrames, TerminalStreamOpcode.Resized)).not.toEqual([])
    )
    const opcodes = harness.binaryFrames.map((bytes) => bytes[2])
    expect(opcodes.indexOf(TerminalStreamOpcode.Resized)).toBeGreaterThan(
      opcodes.indexOf(TerminalStreamOpcode.SnapshotEnd)
    )

    await harness.close()
  })
})
