import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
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
const LINK_BYTES_PER_MS = 100
const PIECE_BYTES = 64 * 1024
const WARM_UP_PIECES = 4
const BURST_PIECES = 4
const RUN_LIMIT_MS = 60_000

type ReplayFacts = {
  producedBytes: number
  deliveredBytes: number
  lastSeq: number
  seqOrdered: boolean
  snapshotFrames: number
  peakInFlightBeforeFirstAck: number
  peakInFlightBurst: number
  completedAtMs: number
  inFlightAtEnd: number
  trace: string[]
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function replayAlternateScreenBurst(options: {
  optedIn: boolean
  alternateScreen: boolean
}): Promise<ReplayFacts> {
  vi.unstubAllEnvs()
  vi.useFakeTimers()
  if (options.optedIn) {
    vi.stubEnv('QUIRKY_TERMINAL_ADAPTIVE_ACK_WINDOW', '1')
  }
  const dataListenerRef: {
    current?: (data: string, meta?: { seq?: number; rawLength?: number }) => void
  } = {}
  const { messages, binaryFrames, handlers } = startDesktopMultiplexSubscribe({
    isTerminalAlternateScreen: vi.fn().mockReturnValue(options.alternateScreen),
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
  let produced = 0
  let delivered = 0
  let inFlight = 0
  let linkFreeAt = 0
  let seen = 0
  let ackedOnce = false
  let peakBeforeFirstAck = 0
  let peakBurst = 0
  let burstStarted = false
  let lastSeq = 0
  let seqOrdered = true
  let snapshotFrames = 0
  const acks: { at: number; bytes: number }[] = []
  const trace: string[] = []

  const produce = (pieces: number): void => {
    for (let i = 0; i < pieces; i++) {
      produced += PIECE_BYTES
      dataListenerRef.current?.('x'.repeat(PIECE_BYTES), {
        seq: produced,
        rawLength: PIECE_BYTES
      })
    }
  }
  const collect = (): void => {
    for (; seen < binaryFrames.length; seen++) {
      const frame = decodeTerminalStreamFrame(binaryFrames[seen]!)
      if (!frame) {
        continue
      }
      if (frame.opcode === TerminalStreamOpcode.SnapshotStart) {
        snapshotFrames++
      }
      if (frame.opcode !== TerminalStreamOpcode.Output) {
        continue
      }
      const bytes = frame.payload.byteLength
      delivered += bytes
      inFlight += bytes
      trace.push(`${now}:+${bytes}=${inFlight}`)
      seqOrdered &&= (frame.seq ?? 0) > lastSeq
      lastSeq = frame.seq ?? lastSeq
      const start = Math.max(now, linkFreeAt)
      linkFreeAt = start + Math.ceil(bytes / LINK_BYTES_PER_MS)
      acks.push({ at: linkFreeAt + 2 * ONE_WAY_MS, bytes })
      if (!ackedOnce) {
        peakBeforeFirstAck = Math.max(peakBeforeFirstAck, inFlight)
      }
      if (burstStarted) {
        peakBurst = Math.max(peakBurst, inFlight)
      }
    }
  }
  const deliverDueAcks = (): void => {
    while (acks.length > 0 && acks[0]!.at <= now) {
      const { bytes } = acks.shift()!
      ackedOnce = true
      inFlight -= bytes
      trace.push(`${now}:-${bytes}=${inFlight}`)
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

  produce(WARM_UP_PIECES)
  collect()
  let completedAtMs = -1
  let nextPhaseAt = Number.POSITIVE_INFINITY
  while (now < RUN_LIMIT_MS) {
    now += STEP_MS
    await vi.advanceTimersByTimeAsync(STEP_MS)
    deliverDueAcks()
    await vi.advanceTimersByTimeAsync(0)
    collect()
    const idle = acks.length === 0 && inFlight === 0
    if (idle && !burstStarted && nextPhaseAt === Number.POSITIVE_INFINITY) {
      nextPhaseAt = now + 1_000
    }
    if (!burstStarted && now >= nextPhaseAt) {
      burstStarted = true
      produce(BURST_PIECES)
      collect()
    } else if (burstStarted && idle && delivered === produced) {
      completedAtMs = now
      break
    }
  }
  return {
    producedBytes: produced,
    deliveredBytes: delivered,
    lastSeq,
    seqOrdered,
    snapshotFrames,
    peakInFlightBeforeFirstAck: peakBeforeFirstAck,
    peakInFlightBurst: peakBurst,
    completedAtMs,
    inFlightAtEnd: inFlight,
    trace
  }
}

describe('adaptive ACK pacing replay on a slow link', () => {
  it('bounds alternate-screen output in flight without losing, reordering or stalling bytes', async () => {
    const paced = await replayAlternateScreenBurst({ optedIn: true, alternateScreen: true })
    const optedOut = await replayAlternateScreenBurst({ optedIn: false, alternateScreen: true })
    const primaryScreen = await replayAlternateScreenBurst({
      optedIn: true,
      alternateScreen: false
    })
    console.info(JSON.stringify({ paced, optedOut, primaryScreen }))

    for (const facts of [paced, optedOut, primaryScreen]) {
      expect(facts.completedAtMs).toBeGreaterThan(0)
      expect(facts.deliveredBytes).toBe(facts.producedBytes)
      expect(facts.lastSeq).toBe(facts.producedBytes)
      expect(facts.seqOrdered).toBe(true)
      expect(facts.snapshotFrames).toBe(0)
      expect(facts.inFlightAtEnd).toBe(0)
    }
    expect(paced.peakInFlightBeforeFirstAck).toBeLessThanOrEqual(64 * 1024)
    expect(paced.peakInFlightBurst).toBeLessThanOrEqual(192 * 1024)
    expect(optedOut.peakInFlightBurst).toBe(BURST_PIECES * PIECE_BYTES)
    expect(primaryScreen.peakInFlightBurst).toBe(optedOut.peakInFlightBurst)
    expect(primaryScreen.completedAtMs).toBe(optedOut.completedAtMs)
  })
})
