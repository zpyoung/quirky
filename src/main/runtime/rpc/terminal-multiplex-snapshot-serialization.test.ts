import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamJson,
  decodeTerminalStreamText
} from '../../../shared/terminal-stream-protocol'
import {
  decodeFrames,
  desktopSubscribeParams,
  framesOf,
  heldSnapshots,
  openDesktopPane,
  outputText,
  resultsOfType,
  snapshotStart,
  snapshotText,
  startMultiplex,
  type MultiplexHarness
} from './terminal-multiplex-test-harness'

type Snapshot = { data: string; cols: number; rows: number }

afterEach(() => {
  vi.useRealTimers()
})

async function subscribeStream(
  streamId: number,
  overrides: Parameters<typeof startMultiplex>[0],
  extra: { viewport?: { cols: number; rows: number }; connectionId?: string } = {}
) {
  const harness = startMultiplex(overrides, { connectionId: extra.connectionId })
  await harness.ready()
  harness.subscribe({
    streamId,
    terminal: 'terminal-1',
    client: { id: 'desktop-1', type: 'desktop' },
    viewport: extra.viewport
  })
  return harness
}

const viewport = { cols: 120, rows: 40 }

/** Sends a tagged snapshot request and returns the frames sent from that point on. */
function requestSnapshot(harness: MultiplexHarness, streamId: number, requestId: number) {
  const mark = harness.binaryFrames.length
  harness.send(
    streamId,
    TerminalStreamOpcode.SnapshotRequest,
    { requestId, scrollbackRows: 5000 },
    2
  )
  return () => harness.binaryFrames.slice(mark)
}

/** Floods 400 distinct rows while the initial snapshot is held, then lets it serialize twice. */
async function floodDuringInitialSnapshot(streamId: number, filler: string) {
  vi.useFakeTimers()
  const held = heldSnapshots<Snapshot>()
  const harness = await subscribeStream(
    streamId,
    { serializeTerminalBuffer: held.serialize },
    { viewport }
  )
  await vi.waitFor(() => expect(harness.listeners.size).toBe(1))
  for (let index = 0; index < 400; index += 1) {
    harness.emit(`${String(index).padStart(3, '0')}${filler}`)
  }
  await vi.waitFor(() => expect(held.serialize).toHaveBeenCalled())
  held.pending.shift()?.({ data: '', cols: 120, rows: 40 })
  await vi.waitFor(() => expect(held.serialize).toHaveBeenCalledTimes(2))
  held.pending.shift()?.({ data: '399', cols: 120, rows: 40 })
  await harness.subscribed()
  await vi.runOnlyPendingTimersAsync()
  return harness
}

describe('terminal multiplex RPC', () => {
  it('keeps a limited retained-tail fallback usable for multiplex first paint', async () => {
    const harness = await subscribeStream(11, {
      readTerminal: vi.fn().mockResolvedValue({
        tail: ['line 120'],
        truncated: false,
        limited: true
      }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue(null)
    })
    await harness.subscribed()

    expect(resultsOfType(harness.messages, 'subscribed')[0]).toMatchObject({
      type: 'subscribed',
      streamId: 11,
      truncated: false
    })
    const [start] = framesOf(harness.binaryFrames, TerminalStreamOpcode.SnapshotStart)
    expect(start?.streamId).toBe(11)
    expect(snapshotStart(harness.binaryFrames)).toMatchObject({ truncated: false })
    expect(snapshotText(harness.binaryFrames)).toBe('line 120\r\n')

    await harness.close()
  })

  it('does not mark a serialized multiplex snapshot truncated from an overflowed read', async () => {
    const harness = startMultiplex({
      readTerminal: vi.fn().mockResolvedValue({
        tail: ['old retained line'],
        truncated: true,
        limited: true
      }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue({
        data: 'authoritative current screen\r\n',
        cols: 120,
        rows: 40
      })
    })
    await harness.ready()
    harness.subscribe(desktopSubscribeParams())
    await harness.subscribed()

    const [start] = framesOf(harness.binaryFrames, TerminalStreamOpcode.SnapshotStart)
    expect(start?.streamId).toBe(7)
    expect(snapshotStart(harness.binaryFrames)).toMatchObject({ truncated: false })
    expect(snapshotText(harness.binaryFrames)).toBe('authoritative current screen\r\n')

    await harness.close()
  })

  it('falls back to smaller requested snapshots when serialized data exceeds the send budget', async () => {
    const serializeTerminalBuffer = vi
      .fn()
      .mockResolvedValueOnce({ data: 'initial', cols: 120, rows: 40 })
      .mockResolvedValueOnce({ data: 'x'.repeat(2 * 1024 * 1024 + 1), cols: 120, rows: 40 })
      .mockResolvedValueOnce({ data: 'budgeted snapshot', cols: 120, rows: 40 })
    const harness = await subscribeStream(14, { serializeTerminalBuffer }, { viewport })
    await harness.subscribed()

    const requested = requestSnapshot(harness, 14, 55)

    await vi.waitFor(() => expect(serializeTerminalBuffer).toHaveBeenCalledTimes(3))
    expect(snapshotStart(requested())).toMatchObject({
      requestId: 55,
      truncatedByByteBudget: true
    })
    expect(serializeTerminalBuffer).toHaveBeenNthCalledWith(2, 'pty-1', { scrollbackRows: 5000 })
    expect(serializeTerminalBuffer).toHaveBeenNthCalledWith(3, 'pty-1', { scrollbackRows: 1000 })
    expect(snapshotText(requested())).toBe('budgeted snapshot')

    await harness.close()
  })

  it('bounds live output queued while a multiplex snapshot is loading', async () => {
    const harness = await floodDuringInitialSnapshot(9, 'x'.repeat(1021))

    const output = outputText(harness.binaryFrames)
    expect(output.length).toBeLessThanOrEqual(256 * 1024)
    expect(output).toBe('')
    expect(snapshotText(harness.binaryFrames)).toBe('399')

    await harness.close()
  })

  it('bounds multibyte live output by encoded bytes while a multiplex snapshot is loading', async () => {
    const harness = await floodDuringInitialSnapshot(10, '界'.repeat(341))

    const output = outputText(harness.binaryFrames)
    expect(new TextEncoder().encode(output).byteLength).toBeLessThanOrEqual(256 * 1024)
    expect(output).toBe('')
    expect(snapshotText(harness.binaryFrames)).toBe('399')

    await harness.close()
  })

  it('retries requested snapshots after live output overflows during serialization', async () => {
    vi.useFakeTimers()
    let resolveRequestedSnapshot: (value: Snapshot) => void = () => {}
    const serializeTerminalBuffer = vi
      .fn()
      .mockResolvedValueOnce({ data: 'initial', cols: 120, rows: 40 })
      .mockImplementationOnce(
        () =>
          new Promise<Snapshot>((resolve) => {
            resolveRequestedSnapshot = resolve
          })
      )
      .mockResolvedValueOnce({ data: 'retry snapshot', cols: 120, rows: 40 })
    const harness = await subscribeStream(12, { serializeTerminalBuffer }, { viewport })
    await harness.subscribed()

    const requested = requestSnapshot(harness, 12, 44)
    await vi.waitFor(() => expect(serializeTerminalBuffer).toHaveBeenCalledTimes(2))
    for (let index = 0; index < 400; index += 1) {
      harness.emit(String(index).padStart(3, '0') + 'x'.repeat(1021))
    }
    resolveRequestedSnapshot({ data: 'requested', cols: 120, rows: 40 })

    await vi.waitFor(() => expect(serializeTerminalBuffer).toHaveBeenCalledTimes(3))
    await vi.waitFor(() =>
      expect(framesOf(requested(), TerminalStreamOpcode.SnapshotEnd)).not.toEqual([])
    )
    expect(snapshotStart(requested())).toMatchObject({ requestId: 44, truncated: false })
    expect(snapshotText(requested())).toBe('retry snapshot')
    expect(outputText(requested())).toBe('')

    harness.emit('live-after-overflow')
    await vi.runOnlyPendingTimersAsync()

    expect(outputText(requested())).toBe('live-after-overflow')

    await harness.close()
  })
})

// An untagged SnapshotRequest is the client's frame-drop resync: its reply
// resets the client terminal to the snapshot's output high-water. Output
// buffered while the snapshot serialized is already inside that snapshot up to
// its seq, so replaying the covered bytes afterward renders the recovered tail
// twice. A tagged (requestId) snapshot feeds a side consumer instead — the
// live view still needs every buffered chunk, so that replay must stay whole.
describe('terminal.multiplex requested-snapshot replay trim', () => {
  async function resync(request: { requestId?: number }, data: string) {
    vi.useFakeTimers()
    let snapshot = { data: 'INITIAL', seq: 0 }
    let deferSerialize = false
    let release = (): void => {}
    const serialize = vi.fn(async () => {
      if (deferSerialize) {
        deferSerialize = false
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return { data: snapshot.data, cols: 80, rows: 24, seq: snapshot.seq }
    })
    const harness = await subscribeStream(5, {
      serializeTerminalBuffer: serialize,
      serializeAuthoritativeTerminalBuffer: serialize,
      getTerminalSize: vi.fn().mockReturnValue({ cols: 80, rows: 24 })
    })
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 5; i += 1) {
        await vi.runOnlyPendingTimersAsync()
      }
    }
    await settle()
    expect(harness.listeners.size).toBe(1)

    snapshot = { data, seq: 12 }
    deferSerialize = true
    harness.send(5, TerminalStreamOpcode.SnapshotRequest, request)
    // Buffered while the snapshot serialized: fully covered by seq 12, and a
    // partial chunk straddling the boundary whose tail the client still needs.
    harness.emit('xxx', { seq: 9, rawLength: 3 })
    harness.emit('bbbccc', { seq: 15, rawLength: 6 })
    release()
    await settle()

    const frames = decodeFrames(harness.binaryFrames)
    const lastStart = frames.findLast(
      (frame) => frame.opcode === TerminalStreamOpcode.SnapshotStart
    )!
    const lastEnd = frames.findLastIndex(
      (frame) => frame.opcode === TerminalStreamOpcode.SnapshotEnd
    )
    const replayed = frames.slice(lastEnd + 1).flatMap((frame) => {
      if (frame.opcode === TerminalStreamOpcode.Output) {
        return [decodeTerminalStreamText(frame.payload)]
      }
      if (frame.opcode === TerminalStreamOpcode.OutputSpan) {
        return [decodeTerminalStreamJson<{ data?: string }>(frame.payload)?.data ?? '']
      }
      return []
    })
    await harness.close()
    return { start: decodeTerminalStreamJson(lastStart.payload), replayed: replayed.join('') }
  }

  it('drops snapshot-covered buffered output after an untagged resync reply', async () => {
    const { start, replayed } = await resync({}, 'RECOVERED')

    expect(start).toMatchObject({ seq: 12 })
    expect(replayed).toBe('ccc')
  })

  it('cuts output that arrives after an untagged resync reply already covers it', async () => {
    const harness = await openDesktopPane({
      serializeTerminalBuffer: vi
        .fn()
        .mockResolvedValueOnce({ data: 'INITIAL', cols: 80, rows: 24, seq: 0 })
        .mockResolvedValue({ data: 'RECOVERED', cols: 80, rows: 24, seq: 5 })
    })
    harness.send(7, TerminalStreamOpcode.SnapshotRequest, {}, 2)
    await vi.waitFor(() =>
      expect(framesOf(harness.binaryFrames, TerminalStreamOpcode.SnapshotEnd)).toHaveLength(1)
    )
    harness.emit('coverLIVE', { seq: 9, rawLength: 9 })
    await vi.waitFor(() => expect(outputText(harness.binaryFrames)).toBe('LIVE'))

    await harness.close()
  })

  it('replays all buffered output untouched after a tagged snapshot reply', async () => {
    const { start, replayed } = await resync({ requestId: 7 }, 'MANUAL')

    expect(start).toMatchObject({ requestId: 7 })
    expect(replayed).toBe('xxxbbbccc')
  })
})

// Transport-level regression for #7329: the daemon's mid-escape tail
// (pendingEscapeTailAnsi) must survive the terminal.multiplex wire so the
// renderer can replay it after the reset. Without threading it through the
// SnapshotStart JSON frame, the tail is lost and the next live chunk renders
// literally ("colors/garbage around what I type").
describe('terminal.multiplex pending-escape-tail threading (#7329)', () => {
  it('carries the daemon pendingEscapeTailAnsi through the SnapshotStart frame', async () => {
    const harness = await subscribeStream(5, {
      serializeTerminalBuffer: vi.fn().mockResolvedValue({
        data: 'user@host:~$ ',
        cols: 80,
        rows: 24,
        seq: 7,
        // The dangling partial the emulator could not serialize.
        pendingEscapeTailAnsi: '\x1b[3',
        alternateScreen: false,
        terminalOwner: 'shell'
      }),
      getTerminalSize: vi.fn().mockReturnValue({ cols: 80, rows: 24 })
    })
    await harness.subscribed()

    expect(snapshotStart(harness.binaryFrames)).toMatchObject({
      pendingEscapeTailAnsi: '\x1b[3',
      alternateScreen: false,
      terminalOwner: 'shell'
    })

    await harness.close()
  })
})
