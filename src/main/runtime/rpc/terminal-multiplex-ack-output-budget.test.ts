import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText,
  type TerminalStreamFrame
} from '../../../shared/terminal-stream-protocol'
import { drainTerminalMultiplexRoundRobin } from './terminal-multiplex-round-robin'
import {
  byteTotal,
  desktopSubscribeParams,
  framesOf,
  outputText,
  startMultiplex,
  waitForResult,
  type MultiplexHarness
} from './terminal-multiplex-test-harness'
import {
  desktopBinaryParams,
  startSubscribe,
  stubSubscribeRuntime
} from './terminal-subscribe-fixture'

afterEach(() => {
  vi.useRealTimers()
})

async function subscribeStream(streamId: number, capabilities?: Record<string, 1>) {
  const harness = startMultiplex()
  await harness.ready()
  harness.subscribe({
    streamId,
    terminal: 'terminal-1',
    client: { id: 'desktop-1', type: 'desktop' },
    viewport: { cols: 120, rows: 40 },
    capabilities
  })
  await harness.subscribed()
  harness.binaryFrames.splice(0)
  return harness
}

const bytesByStream = (frames: TerminalStreamFrame[]): Map<number, number> => {
  const totals = new Map<number, number>()
  for (const frame of frames) {
    totals.set(frame.streamId, (totals.get(frame.streamId) ?? 0) + frame.payload.byteLength)
  }
  return totals
}

const expectInput = (harness: MultiplexHarness, terminal: string, text: string) =>
  vi.waitFor(() =>
    expect(harness.runtime.sendTerminal).toHaveBeenCalledWith(
      terminal,
      { text, enter: false, interrupt: false },
      { inputKind: 'driving' }
    )
  )

describe('terminal multiplex RPC', () => {
  it('flushes multibyte live output when encoded bytes reach the batch budget', async () => {
    vi.useFakeTimers()
    const harness = await subscribeStream(6)

    const multibyteOutput = '界'.repeat(22_000)
    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode')
    harness.emit(multibyteOutput, {
      seq: multibyteOutput.length,
      rawLength: multibyteOutput.length
    })

    const outputFrames = framesOf(harness.binaryFrames, TerminalStreamOpcode.Output)
    expect(outputFrames.length).toBeGreaterThan(1)
    expect(outputFrames.every((frame) => frame.payload.byteLength <= 48 * 1024)).toBe(true)
    expect(outputFrames.map((frame) => frame.seq)).toEqual([16_384, 22_000])
    expect(outputText(harness.binaryFrames)).toBe(multibyteOutput)
    expect(encodeSpy).not.toHaveBeenCalledWith(multibyteOutput)
    encodeSpy.mockRestore()

    await harness.close()
  })

  it('holds ACK-capable multiplex output over budget until the client acknowledges bytes', async () => {
    const harness = await subscribeStream(16, { ackOutput: 1 })

    const output = 'x'.repeat(700 * 1024)
    harness.emit(output, { seq: output.length, rawLength: output.length })

    const initialOutputFrames = framesOf(harness.binaryFrames, TerminalStreamOpcode.Output)
    const initialBytes = byteTotal(initialOutputFrames)
    expect(initialBytes).toBeLessThanOrEqual(512 * 1024)
    expect(initialOutputFrames.length).toBeGreaterThan(0)
    expect(outputText(harness.binaryFrames).length).toBeLessThan(output.length)

    harness.send(16, TerminalStreamOpcode.Input, 'still interactive\r', 2)
    await expectInput(harness, 'terminal-1', 'still interactive\r')

    harness.send(16, TerminalStreamOpcode.Ack, { bytes: initialBytes }, 3)
    expect(framesOf(harness.binaryFrames, TerminalStreamOpcode.Output).length).toBeGreaterThan(
      initialOutputFrames.length
    )

    await harness.close()
  })

  it('round-robins released ACK budget to a later interactive stream', async () => {
    const leafFor = (terminal: string) => ({ ptyId: terminal.replace('terminal-', 'pty-') })
    const harness = startMultiplex({
      resolveLeafForHandle: vi.fn(leafFor),
      resolveLiveLeafForHandle: vi.fn(leafFor),
      serializeTerminalBuffer: vi.fn(async (ptyId: string) => ({
        data: `snapshot-${ptyId}`,
        cols: 120,
        rows: 40
      }))
    })
    await harness.ready()

    const streamIds = [21, 22, 23, 24, 25, 26, 27, 28]
    for (const streamId of streamIds) {
      harness.subscribe(
        {
          streamId,
          terminal: `terminal-${streamId - 20}`,
          client: { id: `desktop-${streamId}`, type: 'desktop' },
          viewport: { cols: 120, rows: 40 },
          capabilities: { ackOutput: 1 }
        },
        streamId
      )
    }
    await harness.subscribed(streamIds.length)
    await vi.waitFor(() => expect(harness.listeners.size).toBe(streamIds.length))
    harness.binaryFrames.splice(0)

    const emit = (pty: number, data: string, seq: number): void =>
      harness.emit(data, { seq, rawLength: data.length }, `pty-${pty}`)
    const fillerOutput = 'f'.repeat(512 * 1024)
    for (let index = 1; index <= 4; index += 1) {
      emit(index, fillerOutput, fillerOutput.length)
    }
    const queuedFillerOutput = 'q'.repeat(256 * 1024)
    for (let index = 1; index <= 4; index += 1) {
      emit(index, queuedFillerOutput, fillerOutput.length + queuedFillerOutput.length)
    }
    const stalledOutput = 's'.repeat(256 * 1024)
    for (let index = 5; index <= 7; index += 1) {
      emit(index, stalledOutput, stalledOutput.length)
    }
    const interactiveOutput = 'interactive-output\r\n'
    emit(8, interactiveOutput, interactiveOutput.length)
    await new Promise((resolve) => setTimeout(resolve, 10))

    const initialFrames = framesOf(harness.binaryFrames, TerminalStreamOpcode.Output)
    const initialBytes = bytesByStream(initialFrames)
    expect(byteTotal(initialFrames)).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(streamIds.map((streamId) => initialBytes.get(streamId) ?? 0)).toEqual([
      ...Array(4).fill(512 * 1024),
      0,
      0,
      0,
      0
    ])

    harness.send(28, TerminalStreamOpcode.Input, 'remote-still-interactive\r', 200)
    await expectInput(harness, 'terminal-8', 'remote-still-interactive\r')

    const frameCountBeforeAck = harness.binaryFrames.length
    harness.send(21, TerminalStreamOpcode.Ack, { bytes: initialBytes.get(21) ?? 0 }, 201)

    const framesAfterAck = () =>
      framesOf(harness.binaryFrames.slice(frameCountBeforeAck), TerminalStreamOpcode.Output)
    await vi.waitFor(() =>
      expect(
        framesAfterAck().some(
          (frame) =>
            frame.streamId === 28 && decodeTerminalStreamText(frame.payload) === interactiveOutput
        )
      ).toBe(true)
    )
    const bytesAfterAck = bytesByStream(framesAfterAck())
    for (const streamId of [25, 26, 27, 21]) {
      expect(bytesAfterAck.get(streamId) ?? 0).toBeGreaterThan(0)
    }
    expect(bytesAfterAck.get(28) ?? 0).toBe(interactiveOutput.length)
    expect(byteTotal(framesAfterAck())).toBeLessThanOrEqual((initialBytes.get(21) ?? 0) * 2)

    await harness.close()
  })

  it('bounds oversized live output frames for subscribed binary streams', async () => {
    vi.useFakeTimers()
    const { runtime, listeners } = stubSubscribeRuntime()
    const stream = startSubscribe(runtime, desktopBinaryParams)
    await waitForResult(stream.messages, 'subscribed')
    stream.binaryFrames.splice(0)

    const output = 'output-line\n'.repeat(8_000)
    listeners[0]?.(output)

    const outputFrames = framesOf(stream.binaryFrames, TerminalStreamOpcode.Output)
    expect(outputFrames.length).toBeGreaterThan(1)
    expect(outputFrames.every((frame) => frame.payload.byteLength <= 48 * 1024)).toBe(true)
    expect(outputText(stream.binaryFrames)).toBe(output)

    runtime.cleanupSubscription('terminal-1:desktop-1')
    await stream.done
  })
})

// Older clients still offer ackOutputSourceRanges; this host never accepts it, so they fall back to byte ACKs.
describe('terminal.multiplex subscribe offering ackOutputSourceRanges', () => {
  const GOLDEN_SUBSCRIBED =
    '{"type":"subscribed","streamId":7,"terminal":"terminal-1","cols":120,"rows":40,"displayMode":"auto","seq":1,"capabilities":{"outputPause":1},"truncated":false}'

  async function runSession(capabilities: Record<string, 1>) {
    const harness = startMultiplex()
    harness.subscribe(desktopSubscribeParams(capabilities))
    await harness.subscribed()
    await vi.waitFor(() => expect(harness.listeners.size).toBe(1))
    const hexFrames = (): string[] =>
      harness.binaryFrames.map((bytes) => Buffer.from(bytes).toString('hex'))

    const flood = 'x'.repeat(700 * 1024)
    harness.emit(flood, { seq: flood.length, rawLength: flood.length })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const beforeAck = hexFrames().length
    // A source-range ACK shape is not a byte ACK, so it must release no credit.
    harness.send(
      7,
      TerminalStreamOpcode.Ack,
      { streamGeneration: 'generation', ackedEndByte: flood.length },
      2
    )
    const afterRangeAck = hexFrames().length
    harness.send(7, TerminalStreamOpcode.Ack, { bytes: flood.length }, 2)
    await new Promise((resolve) => setTimeout(resolve, 20))

    await harness.close()
    return {
      messages: harness.messages.map((message) => JSON.stringify(JSON.parse(message).result)),
      frames: hexFrames(),
      beforeAck,
      afterRangeAck
    }
  }

  it('gets the byte-identical reply and frames of a byte-ACK subscribe', async () => {
    const offered = await runSession({ ackOutput: 1, ackOutputSourceRanges: 1, outputPause: 1 })
    const plain = await runSession({ ackOutput: 1, outputPause: 1 })

    expect(offered.messages).toContain(GOLDEN_SUBSCRIBED)
    expect(offered).toEqual(plain)
    expect(offered.afterRangeAck).toBe(offered.beforeAck)
    expect(offered.frames.length).toBeGreaterThan(offered.beforeAck)
  })
})

describe('terminal multiplex round-robin drain', () => {
  type Queue = { streamId: number; pendingChunks: number }

  const drain = (streams: Queue[], slots: number, cursorStreamId: number | null) => {
    const order: number[] = []
    const cursor = drainTerminalMultiplexRoundRobin({
      streams,
      cursorStreamId,
      canContinue: () => order.length < slots,
      drainOne: (stream) => {
        if (stream.pendingChunks === 0) {
          return false
        }
        stream.pendingChunks -= 1
        order.push(stream.streamId)
        return true
      }
    })
    return { order, cursor }
  }

  it('admits a later interactive stream before older bulk queues refill the window', () => {
    const streams = Array.from({ length: 8 }, (_, index) => ({
      streamId: index + 1,
      pendingChunks: index === 7 ? 1 : 8
    }))

    expect(drain(streams, 8, null)).toEqual({ order: [1, 2, 3, 4, 5, 6, 7, 8], cursor: 8 })
  })

  it('resumes after the previous sender on the next release', () => {
    const streams = [1, 2, 3].map((streamId) => ({ streamId, pendingChunks: 2 }))
    const first = drain(streams, 2, null)

    expect(first.order).toEqual([1, 2])
    expect(drain(streams, 2, first.cursor).order).toEqual([3, 1])
  })
})
