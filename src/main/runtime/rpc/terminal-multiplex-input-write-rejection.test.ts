import './unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from './dispatcher'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { TERMINAL_METHODS } from './methods/terminal'
import {
  TerminalStreamOpcode,
  decodeTerminalInputAck,
  type TerminalInputAckKind
} from '../../../shared/terminal-stream-protocol'
import {
  WRITE_UNAVAILABLE_OPCODE,
  deferred,
  desktopSubscribeParams,
  framesOf,
  makeRequest,
  multiplexRuntime,
  openDesktopPane,
  resultsOfType,
  sendStreamFrame,
  startMultiplex,
  streamSink,
  waitForResult
} from './terminal-multiplex-test-harness'
import { startSubscribe, stubSubscribeRuntime } from './terminal-subscribe-fixture'

const rejectingWrite = () => vi.fn().mockRejectedValue(new Error('terminal_not_writable'))

const sawWriteUnavailable = (frames: Uint8Array[]): boolean =>
  frames.some((frame) => frame[2] === WRITE_UNAVAILABLE_OPCODE)

/** A legacy `terminal.subscribe` binary stream with its replies and frames so far drained. */
async function subscribeBinary(
  runtime: QuirkyRuntimeService,
  client: { id: string; type: 'mobile' | 'desktop' },
  capabilities: Record<string, 1>,
  connectionId: string
) {
  const stream = startSubscribe(
    runtime,
    { terminal: 'terminal-1', client, capabilities },
    { connectionId }
  )
  await waitForResult(stream.messages, 'subscribed')
  const streamId: number = resultsOfType(stream.messages, 'subscribed')[0].streamId
  stream.binaryFrames.splice(0)
  return {
    ...stream,
    sendInput: (text: string): void =>
      sendStreamFrame(stream.handlers, streamId, TerminalStreamOpcode.Input, text)
  }
}

const binaryRuntime = (overrides: Record<string, unknown>) =>
  stubSubscribeRuntime({
    serializeTerminalBuffer: vi.fn().mockResolvedValue(null),
    ...overrides
  }).runtime

describe('terminal multiplex rejected input signalling', () => {
  it('reports when locally accepted input never reaches the process', async () => {
    const sendTerminal = rejectingWrite()
    const harness = await openDesktopPane(
      { sendTerminal },
      { ackOutput: 1, desktopViewportClaims: 1, writeUnavailable: 1 }
    )

    harness.send(7, TerminalStreamOpcode.Input, 'x', 2)

    await vi.waitFor(() => expect(sendTerminal).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(sawWriteUnavailable(harness.binaryFrames)).toBe(true))
  })

  it('does not send an unknown opcode to a legacy client', async () => {
    const sendTerminal = rejectingWrite()
    const harness = await openDesktopPane({ sendTerminal })

    harness.send(7, TerminalStreamOpcode.Input, 'x', 2)

    await vi.waitFor(() => expect(sendTerminal).toHaveBeenCalledOnce())
    expect(sawWriteUnavailable(harness.binaryFrames)).toBe(false)
  })

  it('does not report a late rejection to a replacement stream with the same id', async () => {
    const hostWrite = deferred<{ handle: string; accepted: boolean; bytesWritten: number }>()
    const sendTerminal = vi.fn().mockReturnValue(hostWrite.promise)
    const capabilities = { ackOutput: 1 as const, writeUnavailable: 1 as const }
    const harness = await openDesktopPane({ sendTerminal }, capabilities)
    harness.send(7, TerminalStreamOpcode.Input, 'old', 2)
    await vi.waitFor(() => expect(sendTerminal).toHaveBeenCalledOnce())
    harness.send(7, TerminalStreamOpcode.Unsubscribe, undefined, 3)
    harness.subscribe(desktopSubscribeParams(capabilities))
    await harness.subscribed(2)
    harness.binaryFrames.splice(0)

    hostWrite.resolve({ handle: 'terminal-1', accepted: false, bytesWritten: 0 })
    await hostWrite.promise
    await Promise.resolve()

    expect(sawWriteUnavailable(harness.binaryFrames)).toBe(false)
  })
})

describe('terminal multiplex RPC', () => {
  const withoutSnapshot = {
    serializeTerminalBuffer: vi.fn().mockResolvedValue(null)
  }

  it('drops desktop multiplex input while a mobile client owns the terminal floor', async () => {
    const harness = startMultiplex(
      {
        ...withoutSnapshot,
        getTerminalFitOverride: vi.fn().mockReturnValue({ mode: 'mobile-fit', cols: 49, rows: 20 }),
        getDriver: vi.fn().mockReturnValue({ kind: 'mobile', clientId: 'phone-1' })
      },
      { connectionId: 'conn-locked' }
    )
    await harness.ready()
    harness.subscribe({
      streamId: 7,
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' },
      viewport: { cols: 120, rows: 40 }
    })
    await vi.waitFor(() => expect(harness.handlers.has(7)).toBe(true))
    await vi.waitFor(() =>
      expect(harness.messages.map((msg) => JSON.parse(msg).result)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'fit-override-changed',
            streamId: 7,
            mode: 'mobile-fit',
            cols: 49,
            rows: 20
          }),
          expect.objectContaining({
            type: 'driver-changed',
            streamId: 7,
            driver: { kind: 'mobile', clientId: 'phone-1' }
          })
        ])
      )
    )

    harness.send(7, TerminalStreamOpcode.Input, 'typed while locked', 2)

    expect(harness.runtime.sendTerminal).not.toHaveBeenCalled()
    await harness.close()
  })

  it('preserves LF input frames before writing to the multiplexed PTY', async () => {
    const harness = startMultiplex(withoutSnapshot)
    await harness.ready()
    harness.subscribe({
      streamId: 9,
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' }
    })
    await vi.waitFor(() => expect(harness.handlers.has(9)).toBe(true))

    harness.send(9, TerminalStreamOpcode.Input, 'echo one\necho two\r\n', 2)

    await vi.waitFor(() =>
      expect(harness.runtime.sendTerminal).toHaveBeenCalledWith(
        'terminal-1',
        { text: 'echo one\necho two\r\n', enter: false, interrupt: false },
        { inputKind: 'driving' }
      )
    )
    await harness.close()
  })

  it('preserves LF input frames before writing to the subscribed PTY', async () => {
    const sendTerminal = vi.fn().mockResolvedValue({ accepted: true })
    const runtime = binaryRuntime({ sendTerminal })
    const stream = await subscribeBinary(
      runtime,
      { id: 'desktop-1', type: 'desktop' },
      { terminalBinaryStream: 1 },
      'conn-subscribe-byte-preserving'
    )

    stream.sendInput('printf a\nprintf b\r\n')

    await vi.waitFor(() =>
      expect(sendTerminal).toHaveBeenCalledWith(
        'terminal-1',
        { text: 'printf a\nprintf b\r\n', enter: false, interrupt: false },
        { inputKind: 'driving' }
      )
    )
    runtime.cleanupSubscription('terminal-1:desktop-1')
    await stream.done
  })

  it('reports rejected input on a capable legacy binary stream', async () => {
    const sendTerminal = rejectingWrite()
    const runtime = binaryRuntime({ sendTerminal })
    const stream = await subscribeBinary(
      runtime,
      { id: 'desktop-1', type: 'desktop' },
      { terminalBinaryStream: 1, writeUnavailable: 1 },
      'conn-subscribe-rejected-input'
    )

    stream.sendInput('x')

    await vi.waitFor(() => expect(sendTerminal).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(sawWriteUnavailable(stream.binaryFrames)).toBe(true))
    runtime.cleanupSubscription('terminal-1:desktop-1')
    await stream.done
  })

  it('never sends the rejection opcode to an un-negotiated legacy binary stream', async () => {
    // The mobile client is exactly this subscriber: it declares
    // terminalBinaryStream and nothing else, and its vendored opcode enum knows
    // nothing past 12, so an unsolicited 17 is an unknown opcode on that wire.
    // A capable desktop subscriber shares the runtime and is driven second, so
    // its frame proves the rejection had already been processed for both.
    const sendTerminal = rejectingWrite()
    const runtime = binaryRuntime({
      sendTerminal,
      updateMobileViewport: vi.fn().mockResolvedValue(true)
    })
    const legacy = await subscribeBinary(
      runtime,
      { id: 'mobile-1', type: 'mobile' },
      { terminalBinaryStream: 1 },
      'conn-legacy-mobile-1'
    )
    const capable = await subscribeBinary(
      runtime,
      { id: 'desktop-1', type: 'desktop' },
      { terminalBinaryStream: 1, writeUnavailable: 1 },
      'conn-legacy-desktop-1'
    )

    legacy.sendInput('x')
    capable.sendInput('x')

    await vi.waitFor(() => expect(sendTerminal).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(sawWriteUnavailable(capable.binaryFrames)).toBe(true))
    expect(sawWriteUnavailable(legacy.binaryFrames)).toBe(false)
    runtime.cleanupSubscription('terminal-1:mobile-1')
    runtime.cleanupSubscription('terminal-1:desktop-1')
    await Promise.all([legacy.done, capable.done])
  })
})

describe('terminal multiplex sequenced input across reconnects', () => {
  type ScriptedWrite = 'accept' | 'reject' | 'throw' | 'unverifiable' | 'unhanded'

  function createDispatcher(
    writes: string[],
    writeGate: () => Promise<void> = async () => {},
    scriptedWrites: ScriptedWrite[] = [],
    sendOptions: unknown[] = []
  ): RpcDispatcher {
    const { runtime } = multiplexRuntime({
      sendTerminal: vi.fn(async (_handle: string, action: { text?: string }, options: unknown) => {
        sendOptions.push(options)
        await writeGate()
        const scripted = scriptedWrites.shift() ?? 'accept'
        // 'unverifiable': the SSH provider queued the bytes, then dropped before the handoff settled.
        // 'unhanded': settlement lost, but the provider proves no byte left before it was disposed.
        if (scripted === 'unverifiable' || scripted === 'unhanded') {
          return {
            handle: 'terminal-1',
            accepted: false,
            bytesWritten: 0,
            writeSettlement: {
              outcome: 'unverifiable' as const,
              reason: 'transport_settlement_lost' as const,
              bytesHandedToTransport: scripted === 'unverifiable'
            }
          }
        }
        if (scripted === 'throw') {
          throw new Error('ssh channel write failed')
        }
        if (scripted === 'reject') {
          return { handle: 'terminal-1', accepted: false, bytesWritten: 0 }
        }
        writes.push(action.text ?? '')
        return { handle: 'terminal-1', accepted: true, bytesWritten: action.text?.length ?? 0 }
      })
    })
    return new RpcDispatcher({ runtime, methods: TERMINAL_METHODS })
  }

  async function openConnection(
    dispatcher: RpcDispatcher,
    connectionId: string,
    subscribe: { capabilities: Record<string, 1>; inputSessionId?: string }
  ) {
    const sink = streamSink()
    void dispatcher.dispatchStreaming(makeRequest('terminal.multiplex', {}), sink.reply, {
      connectionId,
      ...sink.transport
    })
    await vi.waitFor(() => expect(sink.handlers.has(0)).toBe(true))
    sendStreamFrame(sink.handlers, 0, TerminalStreamOpcode.Subscribe, {
      streamId: 7,
      terminal: 'terminal-1',
      client: { id: 'desktop-1', type: 'desktop' },
      viewport: { cols: 120, rows: 40 },
      ...subscribe
    })
    await waitForResult(sink.messages, 'subscribed')
    const subscribed: { capabilities?: Record<string, unknown>; inputLedgerId?: string } =
      resultsOfType(sink.messages, 'subscribed')[0]
    return {
      subscribed,
      sendInput: (seq: number, text: string): void =>
        sendStreamFrame(sink.handlers, 7, TerminalStreamOpcode.Input, text, seq),
      inputAcks: (kind: TerminalInputAckKind = 'applied') =>
        framesOf(sink.binaryFrames, TerminalStreamOpcode.InputAck)
          .filter((frame) => decodeTerminalInputAck(frame.payload) === kind)
          .map((frame) => frame.seq),
      writeUnavailableCount: (): number =>
        framesOf(sink.binaryFrames, TerminalStreamOpcode.WriteUnavailable).length
    }
  }

  const paneA = { capabilities: { inputAck: 1 as const }, inputSessionId: 'pane-a' }

  it('writes input replayed on a new connection exactly once, even when the dead connection delivers late', async () => {
    const writes: string[] = []
    const dispatcher = createDispatcher(writes)
    const subscribe = {
      capabilities: { ackOutput: 1 as const, inputAck: 1 as const },
      inputSessionId: 'pane-a'
    }
    const dead = await openConnection(dispatcher, 'conn-dead', subscribe)
    expect(dead.subscribed.capabilities).toMatchObject({ inputAck: 1 })
    dead.sendInput(1, 'PZ600-0')
    await vi.waitFor(() => expect(dead.inputAcks()).toEqual([1]))
    // The ack for seq 2 never reaches the client: the link went silent.
    dead.sendInput(2, '12')

    const replacement = await openConnection(dispatcher, 'conn-replacement', subscribe)
    replacement.sendInput(2, '12')
    replacement.sendInput(3, '3\r')
    // The surviving SSH channel finally flushes the dead connection's buffered copy.
    dead.sendInput(3, '3\r')

    await vi.waitFor(() => expect(replacement.inputAcks()).toEqual([2, 3]))
    expect(writes).toEqual(['PZ600-0', '12', '3\r'])
  })

  it('never acks a write the PTY refused, and asks the same stream to resend instead of remounting', async () => {
    const writes: string[] = []
    const dispatcher = createDispatcher(writes, async () => {}, ['accept', 'reject'])
    const stream = await openConnection(dispatcher, 'conn-first', {
      capabilities: { writeUnavailable: 1, inputAck: 1 },
      inputSessionId: 'pane-a'
    })

    stream.sendInput(1, 'echo a\r')
    stream.sendInput(2, 'echo b\r')
    stream.sendInput(3, 'echo c\r')
    await vi.waitFor(() => expect(stream.inputAcks('resend')).toEqual([1, 1]))

    // Neither the refused seq 2 nor seq 3 behind it may be acked, or the client drops them.
    expect(stream.inputAcks()).toEqual([1])
    expect(writes).toEqual(['echo a\r'])
    // A remount would throw away the client's journal, so a sequenced refusal must not ask for one.
    expect(stream.writeUnavailableCount()).toBe(0)

    // The PTY is writable again: the live stream resends, and typing after it keeps flowing.
    stream.sendInput(2, 'echo b\r')
    stream.sendInput(3, 'echo c\r')
    stream.sendInput(4, 'echo d\r')
    await vi.waitFor(() => expect(stream.inputAcks()).toEqual([1, 2, 3, 4]))
    expect(writes).toEqual(['echo a\r', 'echo b\r', 'echo c\r', 'echo d\r'])
  })

  it('acks sequenced input only once the provider settles its handoff', async () => {
    const sendOptions: unknown[] = []
    const dispatcher = createDispatcher([], async () => {}, ['unverifiable'], sendOptions)
    const connection = await openConnection(dispatcher, 'conn-1', paneA)

    connection.sendInput(1, 'make deploy\r')
    await vi.waitFor(() => expect(connection.inputAcks('delivery-unknown')).toEqual([1]))

    expect(sendOptions[0]).toMatchObject({ requireWriteSettlement: true })
    // Unknown, not refused: a resend could run the command twice.
    expect(connection.inputAcks('resend')).toEqual([])
  })

  it('asks for a resend when an unsettled handoff proves no byte left', async () => {
    const writes: string[] = []
    const dispatcher = createDispatcher(writes, async () => {}, ['unhanded'])
    const connection = await openConnection(dispatcher, 'conn-1', paneA)

    connection.sendInput(1, 'make deploy\r')
    await vi.waitFor(() => expect(connection.inputAcks('resend')).toEqual([0]))

    connection.sendInput(1, 'make deploy\r')
    await vi.waitFor(() => expect(connection.inputAcks()).toEqual([1]))
    expect(writes).toEqual(['make deploy\r'])
  })

  it('tells the client a thrown write has unknown delivery instead of acking it as applied', async () => {
    const writes: string[] = []
    const dispatcher = createDispatcher(writes, async () => {}, ['throw'])
    const connection = await openConnection(dispatcher, 'conn-1', paneA)

    connection.sendInput(1, 'make deploy\r')
    connection.sendInput(2, 'ls\r')
    await vi.waitFor(() => expect(connection.inputAcks()).toEqual([2]))

    expect(connection.inputAcks('delivery-unknown')).toEqual([1])
    expect(writes).toEqual(['ls\r'])
  })

  it('names its input ledger so a restarted runtime is never mistaken for the one that applied input', async () => {
    const before = await openConnection(createDispatcher([]), 'conn-before', paneA)
    // The PTY survives in the daemon; only the runtime (and its in-memory ledger) is new.
    const after = await openConnection(createDispatcher([]), 'conn-after', paneA)

    expect(before.subscribed.inputLedgerId).toEqual(expect.any(String))
    expect(after.subscribed.inputLedgerId).toEqual(expect.any(String))
    expect(after.subscribed.inputLedgerId).not.toBe(before.subscribed.inputLedgerId)
  })

  it('acks a replayed duplicate only after the original write lands', async () => {
    const writes: string[] = []
    let releaseWrite = (): void => {}
    let gated = true
    const dispatcher = createDispatcher(writes, () =>
      gated
        ? new Promise<void>((resolve) => {
            releaseWrite = resolve
          })
        : Promise.resolve()
    )
    const dead = await openConnection(dispatcher, 'conn-dead', paneA)
    dead.sendInput(1, 'make deploy\r')
    const replacement = await openConnection(dispatcher, 'conn-replacement', paneA)
    replacement.sendInput(1, 'make deploy\r')

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(writes).toEqual([])
    expect(replacement.inputAcks()).toEqual([])

    gated = false
    releaseWrite()
    await vi.waitFor(() => expect(replacement.inputAcks()).toEqual([1]))
    expect(writes).toEqual(['make deploy\r'])
  })

  it('keeps input from separate panes independent', async () => {
    const writes: string[] = []
    const dispatcher = createDispatcher(writes)
    const left = await openConnection(dispatcher, 'conn-left', {
      capabilities: { inputAck: 1 },
      inputSessionId: 'pane-left'
    })
    const right = await openConnection(dispatcher, 'conn-right', {
      capabilities: { inputAck: 1 },
      inputSessionId: 'pane-right'
    })

    left.sendInput(1, 'l')
    right.sendInput(1, 'r')

    await vi.waitFor(() => expect(writes).toEqual(['l', 'r']))
  })

  it('leaves a client that did not negotiate input acks on the unsequenced path', async () => {
    const writes: string[] = []
    // An older client never names an input session; a session id without the capability is ignored too.
    const legacy = await openConnection(createDispatcher(writes), 'conn-legacy', {
      capabilities: { ackOutput: 1 },
      inputSessionId: 'pane-legacy'
    })
    expect(legacy.subscribed.capabilities?.inputAck).toBeUndefined()

    legacy.sendInput(2, 'x')
    legacy.sendInput(2, 'x')

    await vi.waitFor(() => expect(writes).toEqual(['x', 'x']))
    expect(legacy.inputAcks()).toEqual([])
  })
})
