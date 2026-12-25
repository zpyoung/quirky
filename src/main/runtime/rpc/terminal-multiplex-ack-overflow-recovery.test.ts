import './unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamJson
} from '../../../shared/terminal-stream-protocol'
import {
  byteTotal,
  decodeFrames,
  framesOf,
  openDesktopPane,
  outputText,
  snapshotStart,
  snapshotText,
  type MultiplexHarness
} from './terminal-multiplex-test-harness'

type SnapshotMeta = { reason?: string; truncated?: boolean; scrollbackRows?: number }

const isRecoveryStart = (frame: ReturnType<typeof decodeFrames>[number]): boolean =>
  frame.opcode === TerminalStreamOpcode.SnapshotStart &&
  decodeTerminalStreamJson<SnapshotMeta>(frame.payload)?.reason === 'ack-pending-overflow'

const sentOutputBytes = (harness: MultiplexHarness): number =>
  byteTotal(framesOf(harness.binaryFrames, TerminalStreamOpcode.Output))

const flood = (harness: MultiplexHarness, length = 3 * 1024 * 1024): void => {
  const output = 'x'.repeat(length)
  harness.emit(output, { seq: length, rawLength: length })
}

describe('terminal multiplex RPC', () => {
  it('caps stalled ACK output and snapshots before resuming retained tail frames', async () => {
    const harness = await openDesktopPane(
      {
        serializeTerminalBuffer: vi
          .fn()
          .mockResolvedValueOnce({ data: 'initial snapshot', cols: 120, rows: 40 })
          .mockResolvedValue({ data: 'recovered snapshot', cols: 120, rows: 40, seq: 99 })
      },
      { ackOutput: 1 }
    )

    flood(harness)
    const initialBytes = sentOutputBytes(harness)
    expect(initialBytes).toBeLessThanOrEqual(512 * 1024)

    harness.send(7, TerminalStreamOpcode.Input, 'still interactive\r', 2)
    await vi.waitFor(() =>
      expect(harness.runtime.sendTerminal).toHaveBeenCalledWith(
        'terminal-1',
        { text: 'still interactive\r', enter: false, interrupt: false },
        { inputKind: 'driving' }
      )
    )

    harness.binaryFrames.splice(0)
    harness.send(7, TerminalStreamOpcode.Ack, { bytes: initialBytes }, 3)

    await vi.waitFor(() =>
      expect(decodeFrames(harness.binaryFrames).some(isRecoveryStart)).toBe(true)
    )
    const drainFrames = decodeFrames(harness.binaryFrames)
    const recoveryStartIndex = drainFrames.findIndex(isRecoveryStart)
    const firstOutputAfterAckIndex = drainFrames.findIndex(
      (frame) => frame.opcode === TerminalStreamOpcode.Output
    )
    expect(recoveryStartIndex).toBeGreaterThanOrEqual(0)
    const recovery = decodeTerminalStreamJson<SnapshotMeta>(
      drainFrames[recoveryStartIndex]!.payload
    )
    // Why: clients discard truncated snapshots; a usable recovery snapshot
    // must not be marked truncated or the dropped output gap is permanent.
    expect(recovery?.truncated).toBe(false)
    // P2-5: the client's history ends before the dropped output, so recovery must carry history to replace it.
    expect(harness.runtime.serializeTerminalBuffer).toHaveBeenLastCalledWith('pty-1', {
      scrollbackRows: 1000
    })
    expect(recovery?.scrollbackRows).toBe(1000)
    expect(firstOutputAfterAckIndex).toBeGreaterThan(recoveryStartIndex)
    expect(snapshotText(harness.binaryFrames)).toBe('recovered snapshot')
    expect(sentOutputBytes(harness)).toBeLessThanOrEqual(256 * 1024)

    await harness.close()
  })

  it.each([
    { failure: 'throws', recover: () => Promise.reject(new Error('snapshot unavailable')) },
    { failure: 'returns no snapshot', recover: () => Promise.resolve(null) }
  ])('ends a stream when ACK overflow recovery serialization $failure', async ({ recover }) => {
    const serializeTerminalBuffer = vi
      .fn()
      .mockResolvedValueOnce({ data: 'initial snapshot', cols: 120, rows: 40 })
      .mockImplementation(recover)
    const harness = await openDesktopPane({ serializeTerminalBuffer })

    flood(harness)
    harness.send(7, TerminalStreamOpcode.Ack, { bytes: sentOutputBytes(harness) }, 2)

    await vi.waitFor(() => {
      const eventTypes = harness.messages.map((message) => JSON.parse(message).result?.type)
      expect(eventTypes).toContain('error')
      expect(eventTypes).toContain('end')
    })
    expect(harness.handlers.has(7)).toBe(false)
    expect(serializeTerminalBuffer).toHaveBeenCalledTimes(2)
    await Promise.resolve()
    await Promise.resolve()
    expect(serializeTerminalBuffer).toHaveBeenCalledTimes(2)

    await harness.close()
  })

  it('trims recovery-covered ACK pending output instead of replaying it', async () => {
    const floodedChars = 3 * 1024 * 1024
    const harness = await openDesktopPane(
      {
        serializeTerminalBuffer: vi
          .fn()
          .mockResolvedValueOnce({ data: 'initial snapshot', cols: 120, rows: 40 })
          // Why: the recovery snapshot seq covers the entire flood, so every
          // retained pending chunk is already contained in the snapshot.
          .mockResolvedValue({ data: 'recovered snapshot', cols: 120, rows: 40, seq: floodedChars })
      },
      { ackOutput: 1 }
    )

    flood(harness, floodedChars)
    const initialBytes = sentOutputBytes(harness)
    expect(initialBytes).toBeLessThanOrEqual(512 * 1024)

    harness.binaryFrames.splice(0)
    harness.send(7, TerminalStreamOpcode.Ack, { bytes: initialBytes }, 2)
    await vi.waitFor(() =>
      expect(framesOf(harness.binaryFrames, TerminalStreamOpcode.SnapshotEnd)).not.toEqual([])
    )

    expect(snapshotText(harness.binaryFrames)).toBe('recovered snapshot')
    // Why: every retained chunk is covered by the recovery snapshot seq;
    // replaying any of them would duplicate snapshot content.
    expect(framesOf(harness.binaryFrames, TerminalStreamOpcode.Output)).toEqual([])

    harness.binaryFrames.splice(0)
    const fresh = 'fresh-after-recovery\r\n'
    harness.emit(fresh, { seq: floodedChars + fresh.length, rawLength: fresh.length })
    await vi.waitFor(() => expect(outputText(harness.binaryFrames)).toBe(fresh))

    await harness.close()
  })
})

// The snapshot's seq is an arbitrary PTY-event boundary, so it routinely falls inside a merged frame.
describe('ACK-overflow recovery seam', () => {
  const windowOverflowChars = 3 * 1024 * 1024

  async function recoverAt(seq: number, output: string, pendingEscapeTailAnsi?: string) {
    const answerYieldedTerminalQueries = vi.fn()
    const harness = await openDesktopPane(
      {
        isSoleRemoteTerminalQueryOwner: () => true,
        answerYieldedTerminalQueries,
        serializeTerminalBuffer: vi
          .fn()
          .mockResolvedValueOnce({ data: 'initial snapshot', cols: 120, rows: 40 })
          .mockResolvedValue({ data: 'recovered', cols: 120, rows: 40, seq, pendingEscapeTailAnsi })
      },
      { ackOutput: 1 }
    )
    harness.emit(output, { seq: output.length, rawLength: output.length })
    const sentBytes = sentOutputBytes(harness)
    harness.binaryFrames.splice(0)
    harness.send(7, TerminalStreamOpcode.Ack, { bytes: sentBytes }, 2)
    await vi.waitFor(() =>
      expect(framesOf(harness.binaryFrames, TerminalStreamOpcode.SnapshotEnd)).toHaveLength(1)
    )
    return { harness, answerYieldedTerminalQueries }
  }

  it('resumes a queued frame at the snapshot seq, mid-escape, without losing its covered query', async () => {
    const tail = '\x1b[3'
    const live = '1mLIVE'
    const output = `${'x'.repeat(windowOverflowChars)}\x1b[c${tail}${live}`
    const seq = output.length - live.length
    const { harness } = await recoverAt(seq, output, tail)

    expect(snapshotStart(harness.binaryFrames)).toMatchObject({
      reason: 'ack-pending-overflow',
      seq,
      pendingEscapeTailAnsi: tail
    })
    await vi.waitFor(() =>
      expect(outputText(harness.binaryFrames)).toBe(`\x18\x1b[c${tail}${live}`)
    )

    await harness.close()
  })

  it('cuts output that was still in transit when the snapshot was sent', async () => {
    const covered = 'late\x1b[c'
    const { harness, answerYieldedTerminalQueries } = await recoverAt(
      windowOverflowChars + covered.length,
      'x'.repeat(windowOverflowChars)
    )

    const late = `${covered}LIVE`
    harness.emit(late, { seq: windowOverflowChars + late.length, rawLength: late.length })
    await vi.waitFor(() => expect(outputText(harness.binaryFrames)).toBe('LIVE'))
    // The viewer never receives the covered query, so main owes its reply.
    expect(answerYieldedTerminalQueries).toHaveBeenCalledExactlyOnceWith('pty-1', '\x1b[c')

    await harness.close()
  })
})

// Snapshot frames bypass the ACK window, so a history-carrying recovery on every ACK of a
// sustained flood outgrew what the client could take in and the host backlog never settled.
describe('ACK-overflow recovery history under a sustained flood', () => {
  it('stays screen-only while the link is saturated and sends history once it drains', async () => {
    let seq = 0
    const serializeTerminalBuffer = vi.fn(
      async (_ptyId: string, opts?: { scrollbackRows?: number }) => ({
        data: (opts?.scrollbackRows ?? 0) > 0 ? 'history\r\nscreen' : 'screen',
        cols: 120,
        rows: 40,
        seq
      })
    )
    const harness = await openDesktopPane({ serializeTerminalBuffer })

    let inFlight = 0
    let ackSeq = 2
    const takeSent = (): { recoveryRows: number[] } => {
      const sent = harness.binaryFrames.splice(0)
      inFlight += byteTotal(framesOf(sent, TerminalStreamOpcode.Output))
      const recoveryRows = decodeFrames(sent)
        .filter(isRecoveryStart)
        .map((frame) => decodeTerminalStreamJson<SnapshotMeta>(frame.payload)?.scrollbackRows ?? -1)
      return { recoveryRows }
    }
    const ack = async (bytes: number): Promise<{ recoveryRows: number[] }> => {
      inFlight -= bytes
      harness.send(7, TerminalStreamOpcode.Ack, { bytes }, ackSeq++)
      await vi.waitFor(() =>
        expect(serializeTerminalBuffer.mock.results.at(-1)?.type).toBe('return')
      )
      await new Promise((resolve) => setTimeout(resolve, 0))
      return takeSent()
    }
    const sustain = (): void => {
      const chunk = 'x'.repeat(1024 * 1024)
      seq += chunk.length
      harness.emit(chunk, { seq, rawLength: chunk.length })
    }

    sustain()
    takeSent()
    const duringFlood: number[] = []
    for (let round = 0; round < 5; round++) {
      // The client acks one batch while the flood keeps the window full.
      duringFlood.push(...(await ack(192 * 1024)).recoveryRows)
      sustain()
      takeSent()
    }
    expect(duringFlood.length).toBeGreaterThan(0)
    expect(duringFlood.every((rows) => rows === 0)).toBe(true)

    // The flood stops and the client catches up: one recovery replaces the screen-only image.
    const settled: number[] = []
    for (let round = 0; round < 10 && inFlight > 0; round++) {
      settled.push(...(await ack(inFlight)).recoveryRows)
    }
    expect(inFlight).toBe(0)
    expect(settled).toEqual([1000])
    expect(serializeTerminalBuffer).toHaveBeenLastCalledWith('pty-1', { scrollbackRows: 1000 })

    await harness.close()
  })
})
