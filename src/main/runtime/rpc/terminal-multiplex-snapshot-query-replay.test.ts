import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText
} from '../../../shared/terminal-stream-protocol'
import {
  decodeFrames,
  deferred,
  desktopSubscribeParams,
  framesOf,
  outputText,
  startMultiplex
} from './terminal-multiplex-test-harness'
import {
  TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES,
  TERMINAL_MULTIPLEX_PENDING_MAX_BYTES
} from '../../../shared/terminal-multiplex-flow-control'

type Snapshot = {
  data: string
  cols: number
  rows: number
  seq: number
  pendingEscapeTailAnsi?: string
}

const emptySnapshot = (seq: number): Snapshot => ({ data: '', cols: 80, rows: 24, seq })

/** Live output frames the client received after the latest snapshot finished. */
function liveAfterLastSnapshot(frames: Uint8Array<ArrayBufferLike>[]) {
  const decoded = decodeFrames(frames)
  const snapshotEnd = decoded.findLastIndex(
    (frame) => frame.opcode === TerminalStreamOpcode.SnapshotEnd
  )
  return decoded
    .slice(snapshotEnd + 1)
    .filter((frame) => frame.opcode === TerminalStreamOpcode.Output)
}

const liveText = (frames: ReturnType<typeof liveAfterLastSnapshot>): string =>
  frames.map((frame) => decodeTerminalStreamText(frame.payload)).join('')

afterEach(() => vi.useRealTimers())

describe.each([
  { parserState: 'ground', pending: '', suffix: 'AFTER', soleOwner: true },
  { parserState: 'CSI', pending: '\x1b[31', suffix: 'mAFTER', soleOwner: true },
  { parserState: 'OSC', pending: '\x1b]777;payload', suffix: 'end\x07AFTER', soleOwner: true },
  { parserState: 'DCS', pending: '\x1bP1qpayload', suffix: 'end\x1b\\AFTER', soleOwner: true },
  { parserState: 'ground with another owner', pending: '', suffix: 'AFTER', soleOwner: false }
])(
  'multiplex snapshot-covered queries with $parserState parser state',
  ({ pending, suffix, soleOwner }) => {
    it.each(['initial', 'requested'] as const)(
      'preserves DA1 ownership across the %s snapshot without replaying stale CPR',
      async (kind) => {
        vi.useFakeTimers()
        const snapshot = deferred<Snapshot>()
        let snapshotHeld = false
        let holdSnapshot = kind === 'initial'
        const answerYieldedTerminalQueries = vi.fn()
        const harness = startMultiplex({
          isSoleRemoteTerminalQueryOwner: () => soleOwner,
          answerYieldedTerminalQueries,
          serializeTerminalBuffer: vi.fn(async () => {
            if (!holdSnapshot) {
              return emptySnapshot(0)
            }
            snapshotHeld = true
            return snapshot.promise
          })
        })
        try {
          await harness.ready()
          harness.subscribe(desktopSubscribeParams())
          await vi.waitFor(() => expect(harness.listeners.size).toBe(1))
          if (kind === 'requested') {
            await harness.subscribed()
            holdSnapshot = true
            harness.send(7, TerminalStreamOpcode.SnapshotRequest, {}, 2)
          }
          await vi.waitFor(() => expect(snapshotHeld).toBe(true))
          const prefix = 'covered\x1b[6n\x1b['
          const finalChunk = `c${pending}${suffix}`
          const snapshotSeq = prefix.length + 1 + pending.length
          harness.emit(prefix, { seq: prefix.length, rawLength: prefix.length })
          harness.emit(finalChunk, {
            seq: prefix.length + finalChunk.length,
            rawLength: finalChunk.length
          })
          snapshot.resolve({
            data: 'covered',
            cols: 80,
            rows: 24,
            seq: snapshotSeq,
            pendingEscapeTailAnsi: pending
          })
          await vi.runOnlyPendingTimersAsync()

          const live = liveAfterLastSnapshot(harness.binaryFrames)
          expect(liveText(live)).toBe(
            soleOwner ? `${pending ? '\x18' : ''}\x1b[c${pending}${suffix}` : suffix
          )
          if (soleOwner) {
            expect(live[0]?.seq).toBe(0)
          }

          const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
          const replies: string[] = []
          terminal.onData((reply) => replies.push(reply))
          try {
            const seeded = new Promise<void>((resolve) => terminal.write(pending, resolve))
            await vi.runOnlyPendingTimersAsync()
            await seeded
            for (const frame of live) {
              const parsed = new Promise<void>((resolve) =>
                terminal.write(decodeTerminalStreamText(frame.payload), resolve)
              )
              await vi.runOnlyPendingTimersAsync()
              await parsed
            }
            expect(replies).toEqual(soleOwner ? ['\x1b[?1;2c'] : [])
            expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('AFTER')
          } finally {
            terminal.dispose()
          }
        } finally {
          await harness.close()
        }
        expect(answerYieldedTerminalQueries).not.toHaveBeenCalled()
      }
    )
  }
)

it.each([
  { queryCount: 2, action: 'pause' },
  { queryCount: 20, action: 'drain' },
  { queryCount: 200, action: 'drain' }
])(
  'preserves bounded query ownership for $queryCount transformed queries during $action',
  async ({ queryCount, action }) => {
    vi.useFakeTimers()
    const snapshot = deferred<Snapshot>()
    let snapshotHeld = false
    let holdSnapshot = false
    const answerYieldedTerminalQueries = vi.fn()
    const harness = startMultiplex({
      isSoleRemoteTerminalQueryOwner: () => true,
      answerYieldedTerminalQueries,
      serializeTerminalBuffer: vi.fn(async () => {
        if (!holdSnapshot) {
          return emptySnapshot(0)
        }
        snapshotHeld = true
        return snapshot.promise
      })
    })
    const send = (opcode: TerminalStreamOpcode, payload: object): void =>
      harness.send(7, opcode, payload, 2)
    try {
      await harness.ready()
      harness.subscribe(desktopSubscribeParams({ ackOutput: 1, outputPause: 1 }))
      await harness.subscribed()
      const fill = 'x'.repeat(TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES - 3)
      harness.emit(fill, { seq: fill.length, rawLength: fill.length })
      await vi.runOnlyPendingTimersAsync()
      harness.binaryFrames.splice(0)
      holdSnapshot = true
      send(TerminalStreamOpcode.SnapshotRequest, {})
      await vi.waitFor(() => expect(snapshotHeld).toBe(true))
      const rawLength = queryCount * 10
      const seq = fill.length + rawLength
      harness.emit('\x1b[c'.repeat(queryCount), { seq, rawLength, transformed: true })
      snapshot.resolve(emptySnapshot(seq))
      await vi.runOnlyPendingTimersAsync()
      if (action === 'pause') {
        send(TerminalStreamOpcode.SetOutputPaused, { paused: true })
      } else {
        send(TerminalStreamOpcode.Ack, { bytes: fill.length + 3 })
        await vi.runOnlyPendingTimersAsync()
      }
      expect(outputText(harness.binaryFrames)).toBe('\x1b[c'.repeat(action === 'pause' ? 1 : 16))
      if (action === 'pause') {
        expect(answerYieldedTerminalQueries).toHaveBeenCalledExactlyOnceWith('pty-1', '\x1b[c')
      } else {
        expect(answerYieldedTerminalQueries).not.toHaveBeenCalled()
      }
    } finally {
      await harness.close()
    }
  }
)

type ReleaseHeldSnapshot = (extra?: { pendingEscapeTailAnsi?: string }) => void

async function startSoleQueryOwnerStream() {
  let seq = 0
  let holdNextSnapshot = false
  let releaseSnapshot: ReleaseHeldSnapshot | undefined
  const answerYieldedTerminalQueries = vi.fn()
  const harness = startMultiplex({
    isSoleRemoteTerminalQueryOwner: () => true,
    answerYieldedTerminalQueries,
    serializeTerminalBuffer: vi.fn(async () => {
      if (!holdNextSnapshot) {
        return emptySnapshot(seq)
      }
      holdNextSnapshot = false
      return new Promise<Snapshot>((resolve) => {
        releaseSnapshot = (extra) => resolve({ ...emptySnapshot(seq), ...extra })
      })
    })
  })
  await harness.ready()
  return {
    answerYieldedTerminalQueries,
    holdNextSnapshot: (): void => {
      holdNextSnapshot = true
    },
    held: async (): Promise<ReleaseHeldSnapshot> => {
      await vi.waitFor(() => expect(releaseSnapshot).toBeDefined())
      const release = releaseSnapshot!
      releaseSnapshot = undefined
      return release
    },
    subscribe: async (): Promise<void> => {
      harness.subscribe(desktopSubscribeParams())
      await vi.waitFor(() => expect(harness.listeners.size).toBe(1))
    },
    waitSubscribed: () => harness.subscribed(),
    send: (opcode: TerminalStreamOpcode, payload: object): void =>
      harness.send(7, opcode, payload, 2),
    emit: async (data: string, { holdInBatcher = false } = {}): Promise<void> => {
      seq += data.length
      harness.emit(data, { seq, rawLength: data.length })
      if (!holdInBatcher) {
        await vi.runOnlyPendingTimersAsync()
      }
    },
    currentSeq: (): number => seq,
    snapshotEndCount: (): number =>
      framesOf(harness.binaryFrames, TerminalStreamOpcode.SnapshotEnd).length,
    /** `viewerCutoffSeq` mirrors the viewer dropping seq'd output its recovery snapshot covers. */
    outputAfterLastSnapshot: (viewerCutoffSeq = 0): string =>
      liveText(
        liveAfterLastSnapshot(harness.binaryFrames).filter(
          (frame) => !frame.seq || frame.seq > viewerCutoffSeq
        )
      ),
    cleanup: harness.close
  }
}

it('replays DA1 trimmed from an overflowed ACK queue after the recovery snapshot', async () => {
  vi.useFakeTimers()
  const stream = await startSoleQueryOwnerStream()
  try {
    await stream.subscribe()
    await stream.waitSubscribed()
    await stream.emit('x'.repeat(TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES))
    await stream.emit('\x1b[c')
    await stream.emit('y'.repeat(TERMINAL_MULTIPLEX_PENDING_MAX_BYTES))
    stream.send(TerminalStreamOpcode.Ack, {
      bytes: TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES
    })
    await vi.runOnlyPendingTimersAsync()
    await vi.runOnlyPendingTimersAsync()

    expect(stream.outputAfterLastSnapshot()).toBe('\x1b[c')
    expect(stream.answerYieldedTerminalQueries).not.toHaveBeenCalled()
  } finally {
    await stream.cleanup()
  }
})

it('replays DA1 still batched when the ACK recovery snapshot covers it', async () => {
  vi.useFakeTimers()
  const stream = await startSoleQueryOwnerStream()
  try {
    await stream.subscribe()
    await stream.waitSubscribed()
    await stream.emit('x'.repeat(TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES))
    await stream.emit('y'.repeat(TERMINAL_MULTIPLEX_PENDING_MAX_BYTES + 1))
    stream.holdNextSnapshot()
    stream.send(TerminalStreamOpcode.Ack, {
      bytes: TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES
    })
    const release = await stream.held()
    await stream.emit('\x1b[c', { holdInBatcher: true })
    const snapshotSeq = stream.currentSeq()
    const snapshotEnds = stream.snapshotEndCount()
    release()
    // Publish recovery before the batcher's flush timer fires.
    for (let turn = 0; turn < 50 && stream.snapshotEndCount() === snapshotEnds; turn += 1) {
      await Promise.resolve()
    }
    expect(stream.snapshotEndCount()).toBe(snapshotEnds + 1)
    await vi.runOnlyPendingTimersAsync()

    expect(stream.outputAfterLastSnapshot(snapshotSeq)).toBe('\x1b[c')
    expect(stream.answerYieldedTerminalQueries).not.toHaveBeenCalled()
  } finally {
    await stream.cleanup()
  }
})

it.each(['initial', 'requested'] as const)(
  'replays DA1 discarded when %s snapshot buffering overflows',
  async (kind) => {
    vi.useFakeTimers()
    const stream = await startSoleQueryOwnerStream()
    try {
      if (kind === 'initial') {
        stream.holdNextSnapshot()
        await stream.subscribe()
      } else {
        await stream.subscribe()
        await stream.waitSubscribed()
        stream.holdNextSnapshot()
        stream.send(TerminalStreamOpcode.SnapshotRequest, {})
      }
      const release = await stream.held()
      await stream.emit('\x1b[c')
      await stream.emit('y'.repeat(TERMINAL_MULTIPLEX_PENDING_MAX_BYTES))
      release()
      await vi.runOnlyPendingTimersAsync()
      await vi.runOnlyPendingTimersAsync()

      expect(stream.outputAfterLastSnapshot()).toBe('\x1b[c')
      expect(stream.answerYieldedTerminalQueries).not.toHaveBeenCalled()
    } finally {
      await stream.cleanup()
    }
  }
)

it('drops a superseded snapshot replay and its escape tail queued behind the ACK window', async () => {
  vi.useFakeTimers()
  const stream = await startSoleQueryOwnerStream()
  try {
    await stream.subscribe()
    await stream.waitSubscribed()
    await stream.emit('x'.repeat(TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES))
    stream.holdNextSnapshot()
    stream.send(TerminalStreamOpcode.SnapshotRequest, {})
    const release = await stream.held()
    await stream.emit('\x1b[c\x1b[31')
    release({ pendingEscapeTailAnsi: '\x1b[31' })
    await vi.runOnlyPendingTimersAsync()
    stream.send(TerminalStreamOpcode.SnapshotRequest, {})
    await vi.runOnlyPendingTimersAsync()
    stream.send(TerminalStreamOpcode.Ack, {
      bytes: TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES
    })
    await vi.runOnlyPendingTimersAsync()

    expect(stream.outputAfterLastSnapshot()).toBe('\x1b[c')
    expect(stream.answerYieldedTerminalQueries).not.toHaveBeenCalled()
  } finally {
    await stream.cleanup()
  }
})
