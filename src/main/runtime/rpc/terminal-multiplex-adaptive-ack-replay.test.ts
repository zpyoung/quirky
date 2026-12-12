import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson
} from '../../../shared/terminal-stream-protocol'
import {
  sendDesktopMultiplexSubscribe,
  startDesktopMultiplexSubscribe
} from './terminal-multiplex-test-harness'

const STREAM_ID = 7
const STEP_MS = 5
const ONE_WAY_MS = 100
const RUN_LIMIT_MS = 120_000
const LEGACY_STREAM_MAX_WINDOW_BYTES = 2 * 1024 * 1024

type ReplayFacts = {
  producedBytes: number
  finalSeq: number
  seqOrdered: boolean
  snapshotFrames: number
  peakInFlightBeforeFirstAck: number
  peakInFlight: number
  completedAtMs: number
  inFlightAtEnd: number
  inFlightEverySecond: number[]
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function replayAlternateScreenOutput(options: {
  optedIn: boolean
  alternateScreen: boolean
  linkBytesPerMs: number
  pieceBytes: number
  pieceTimesMs: number[]
}): Promise<ReplayFacts> {
  vi.unstubAllEnvs()
  vi.useFakeTimers()
  if (options.optedIn) {
    vi.stubEnv('QUIRKY_TERMINAL_ADAPTIVE_ACK_WINDOW', '1')
  }
  const state = { produced: 0 }
  const dataListenerRef: {
    current?: (data: string, meta?: { seq?: number; rawLength?: number }) => void
  } = {}
  const { messages, binaryFrames, handlers } = startDesktopMultiplexSubscribe({
    isTerminalAlternateScreen: vi.fn().mockReturnValue(options.alternateScreen),
    serializeTerminalBuffer: vi.fn(async () => ({
      data: 'snapshot',
      cols: 120,
      rows: 40,
      seq: state.produced
    })),
    subscribeToTerminalData: vi.fn(
      (
        _: string,
        listener: (data: string, meta?: { seq?: number; rawLength?: number }) => void
      ) => {
        dataListenerRef.current = listener
        return vi.fn()
      }
    )
  })
  await vi.waitFor(() =>
    expect(messages.some((msg) => JSON.parse(msg).result?.type === 'ready')).toBe(true)
  )
  sendDesktopMultiplexSubscribe(handlers, { ackOutput: 1 })
  await vi.waitFor(() =>
    expect(messages.some((msg) => JSON.parse(msg).result?.type === 'subscribed')).toBe(true)
  )
  binaryFrames.splice(0)

  const clockStart = performance.now()
  vi.advanceTimersByTime(STEP_MS)
  expect(performance.now() - clockStart).toBe(STEP_MS)

  let now = 0
  let nextPiece = 0
  let inFlight = 0
  let linkFreeAt = 0
  let seen = 0
  let ackedOnce = false
  let peakBeforeFirstAck = 0
  let peakInFlight = 0
  let finalSeq = 0
  let outputSeq = 0
  let seqOrdered = true
  let snapshotFrames = 0
  let completedAtMs = -1
  const inFlightEverySecond: number[] = []
  const acks: { at: number; bytes: number }[] = []

  const produceDuePieces = (): void => {
    while (nextPiece < options.pieceTimesMs.length && options.pieceTimesMs[nextPiece]! <= now) {
      nextPiece++
      state.produced += options.pieceBytes
      dataListenerRef.current?.('x'.repeat(options.pieceBytes), {
        seq: state.produced,
        rawLength: options.pieceBytes
      })
    }
  }
  const collect = (): void => {
    for (; seen < binaryFrames.length; seen++) {
      const frame = decodeTerminalStreamFrame(binaryFrames[seen]!)
      if (frame?.opcode === TerminalStreamOpcode.SnapshotStart) {
        snapshotFrames++
        finalSeq = Math.max(
          finalSeq,
          decodeTerminalStreamJson<{ seq?: number }>(frame.payload)?.seq ?? 0
        )
      }
      if (frame?.opcode !== TerminalStreamOpcode.Output) {
        continue
      }
      const bytes = frame.payload.byteLength
      inFlight += bytes
      peakInFlight = Math.max(peakInFlight, inFlight)
      if (!ackedOnce) {
        peakBeforeFirstAck = Math.max(peakBeforeFirstAck, inFlight)
      }
      seqOrdered &&= (frame.seq ?? 0) > outputSeq
      outputSeq = frame.seq ?? outputSeq
      finalSeq = Math.max(finalSeq, outputSeq)
      linkFreeAt = Math.max(now, linkFreeAt) + Math.ceil(bytes / options.linkBytesPerMs)
      acks.push({ at: linkFreeAt + 2 * ONE_WAY_MS, bytes })
    }
  }
  const deliverDueAcks = (): void => {
    while (acks.length > 0 && acks[0]!.at <= now) {
      const { bytes } = acks.shift()!
      ackedOnce = true
      inFlight -= bytes
      handlers.get(STREAM_ID)?.(
        decodeTerminalStreamFrame(
          encodeTerminalStreamFrame({
            opcode: TerminalStreamOpcode.Ack,
            streamId: STREAM_ID,
            seq: 0,
            payload: encodeTerminalStreamJson({ bytes })
          })
        )!
      )
    }
  }

  produceDuePieces()
  collect()
  while (now < RUN_LIMIT_MS) {
    now += STEP_MS
    await vi.advanceTimersByTimeAsync(STEP_MS)
    deliverDueAcks()
    produceDuePieces()
    await vi.advanceTimersByTimeAsync(0)
    collect()
    if (now % 1_000 === 0) {
      inFlightEverySecond.push(inFlight)
    }
    if (
      nextPiece === options.pieceTimesMs.length &&
      acks.length === 0 &&
      inFlight === 0 &&
      finalSeq === state.produced
    ) {
      completedAtMs = now
      break
    }
  }
  return {
    producedBytes: state.produced,
    finalSeq,
    seqOrdered,
    snapshotFrames,
    peakInFlightBeforeFirstAck: peakBeforeFirstAck,
    peakInFlight,
    completedAtMs,
    inFlightAtEnd: inFlight,
    inFlightEverySecond
  }
}

function expectNothingLostOrStalled(facts: ReplayFacts): void {
  expect(facts.completedAtMs).toBeGreaterThan(0)
  expect(facts.finalSeq).toBe(facts.producedBytes)
  expect(facts.seqOrdered).toBe(true)
  expect(facts.inFlightAtEnd).toBe(0)
  expect(facts.peakInFlight).toBeLessThanOrEqual(LEGACY_STREAM_MAX_WINDOW_BYTES)
}

describe('adaptive ACK pacing replay on a slow link', () => {
  const replayAll = async (
    scenario: { linkBytesPerMs: number; pieceBytes: number; pieceTimesMs: number[] },
    log: string
  ) => {
    const paced = await replayAlternateScreenOutput({
      ...scenario,
      optedIn: true,
      alternateScreen: true
    })
    const optedOut = await replayAlternateScreenOutput({
      ...scenario,
      optedIn: false,
      alternateScreen: true
    })
    const primaryScreen = await replayAlternateScreenOutput({
      ...scenario,
      optedIn: true,
      alternateScreen: false
    })
    console.info(`QRK-273 ${log} ${JSON.stringify({ paced, optedOut, primaryScreen })}`)
    for (const facts of [paced, optedOut, primaryScreen]) {
      expectNothingLostOrStalled(facts)
    }
    expect(primaryScreen).toEqual(optedOut)
    return { paced, optedOut, primaryScreen }
  }

  it('holds the probe window, then follows the legacy window while the link is not saturated', async () => {
    const { paced, optedOut } = await replayAll(
      { linkBytesPerMs: 100, pieceBytes: 64 * 1024, pieceTimesMs: [0, 0, 0, 0] },
      'small-burst'
    )
    expect(paced.snapshotFrames).toBe(0)
    expect(optedOut.snapshotFrames).toBe(0)
    expect(paced.peakInFlightBeforeFirstAck).toBeLessThanOrEqual(64 * 1024)
    expect(optedOut.peakInFlightBeforeFirstAck).toBe(4 * 64 * 1024)
    expect(Math.abs(paced.completedAtMs - optedOut.completedAtMs)).toBeLessThanOrEqual(100)
  })

  it('keeps a 512 KiB startup burst within the pending cap by ending the probe early', async () => {
    const { paced, optedOut } = await replayAll(
      { linkBytesPerMs: 100, pieceBytes: 64 * 1024, pieceTimesMs: Array(8).fill(0) },
      'large-initial-burst'
    )
    expect(paced.snapshotFrames).toBe(0)
    expect(optedOut.snapshotFrames).toBe(0)
    expect(paced.peakInFlight).toBeLessThanOrEqual(optedOut.peakInFlight)
    expect(paced.completedAtMs).toBe(optedOut.completedAtMs)
  })

  it('never exceeds the legacy window and settles every byte under a sustained flood', async () => {
    const { paced, optedOut } = await replayAll(
      {
        linkBytesPerMs: 400,
        pieceBytes: 64 * 1024,
        pieceTimesMs: Array.from({ length: 150 }, (_, index) => index * 100)
      },
      'sustained-flood'
    )
    expect(paced.peakInFlight).toBeLessThanOrEqual(optedOut.peakInFlight)
  })
})
