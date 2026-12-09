import type { Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonStreamDataBatcher } from './daemon-stream-data-batcher'
import { backgroundSessionDropCapChars } from './daemon-stream-keep-tail-drop'
import {
  SessionProducerPause,
  STREAM_BACKPRESSURE_STALL_WATCHDOG_MS
} from './session-producer-pause'
import type { DaemonEvent } from './types'

const MiB = 1024 * 1024
const CHUNK = 'x'.repeat(64 * 1024)

/** A stream socket whose peer accepts nothing until drain() is called — the half-open link that
 *  neither drains nor closes. */
function createStallableSocket() {
  const written: DaemonEvent[] = []
  const completions: (() => void)[] = []
  let buffered = 0
  const socket = {
    destroyed: false,
    get writableLength(): number {
      return buffered
    },
    write(line: string, complete?: () => void): boolean {
      const event: DaemonEvent = JSON.parse(line)
      written.push(event)
      buffered += Buffer.byteLength(line)
      if (complete) {
        completions.push(complete)
      }
      return false
    }
  }
  const drain = (): void => {
    buffered = 0
    for (const complete of completions.splice(0)) {
      complete()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the batcher only uses write/writableLength/destroyed, all implemented above.
  return { socket: socket as unknown as Socket, written, drain }
}

function droppedChars(written: readonly DaemonEvent[]): number {
  return written.reduce(
    (total, event) => (event.event === 'dataGap' ? total + event.payload.droppedChars : total),
    0
  )
}

function createWiring() {
  const { socket, written, drain } = createStallableSocket()
  const subprocess = { pause: vi.fn(), resume: vi.fn() }
  const producer = new SessionProducerPause(subprocess)
  const batcher = new DaemonStreamDataBatcher(() => ({ streamSocket: socket }), {
    // Mirrors DaemonServer's wiring onto TerminalHost.
    onProducerBackpressureChanged: (_sessionId, paused, onStallTimeout) => {
      if (paused) {
        return producer.pause('stream', true, onStallTimeout)
      }
      producer.resumeClient('stream')
      return undefined
    }
  })
  const produceUntilPaused = (): number => {
    let produced = 0
    while (subprocess.pause.mock.calls.length === 0 && produced < 8 * MiB) {
      batcher.enqueue('client', 'flood', CHUNK)
      batcher.flush('client')
      produced += CHUNK.length
    }
    expect(subprocess.pause).toHaveBeenCalledOnce()
    return produced
  }
  const drainFully = (advanceMsPerPass = 0): void => {
    for (let pass = 0; pass < 200 && batcher.queuedCharsForClient('client') > 0; pass++) {
      vi.advanceTimersByTime(advanceMsPerPass)
      drain()
      batcher.flush('client')
    }
    // Settle the last writes: the session stays accounted until the kernel takes its in-flight bytes.
    drain()
    expect(batcher.queuedCharsForClient('client')).toBe(0)
  }
  return {
    batcher,
    drainFully,
    produceUntilPaused,
    subprocess,
    written
  }
}

describe('producer stall watchdog end to end', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('turns a wedged consumer into a data gap instead of a frozen shell', () => {
    vi.useFakeTimers()
    const { batcher, drainFully, produceUntilPaused, subprocess, written } = createWiring()
    const beforePause = produceUntilPaused()
    expect(droppedChars(written)).toBe(0)

    vi.advanceTimersByTime(STREAM_BACKPRESSURE_STALL_WATCHDOG_MS)
    expect(subprocess.resume).toHaveBeenCalledOnce()

    // Per-session pausing can leave the initial backlog in the socket, below the keep-tail cap.
    const dropCap = backgroundSessionDropCapChars(1)
    const chunks = Math.ceil((2 * dropCap) / CHUNK.length)
    for (let chunk = 0; chunk < chunks; chunk++) {
      batcher.enqueue('client', 'flood', CHUNK)
      batcher.flush('client')
    }
    expect(subprocess.pause).toHaveBeenCalledOnce()
    expect(batcher.queuedCharsForClient('client')).toBeLessThanOrEqual(dropCap)

    expect(droppedChars(written)).toBe(0)
    const recoveryStartsAt = written.length
    drainFully()

    const delivered = written.reduce(
      (total, event) => (event.event === 'data' ? total + event.payload.data.length : total),
      0
    )
    const lost = beforePause + chunks * CHUNK.length - delivered
    expect(lost).toBeGreaterThan(0)
    expect(written[recoveryStartsAt]).toMatchObject({
      event: 'dataGap',
      sessionId: 'flood',
      payload: { droppedChars: lost, sequenceChars: lost }
    })
    expect(droppedChars(written)).toBe(lost)
  })

  it('restores ordinary pausing once the consumer catches up', () => {
    vi.useFakeTimers()
    const { batcher, drainFully, produceUntilPaused, subprocess, written } = createWiring()
    produceUntilPaused()
    vi.advanceTimersByTime(STREAM_BACKPRESSURE_STALL_WATCHDOG_MS)
    drainFully()

    const gapBefore = droppedChars(written)
    let produced = 0
    while (subprocess.pause.mock.calls.length < 2 && produced < 8 * MiB) {
      batcher.enqueue('client', 'flood', CHUNK)
      batcher.flush('client')
      produced += CHUNK.length
    }
    expect(subprocess.pause).toHaveBeenCalledTimes(2)
    expect(droppedChars(written)).toBe(gapBefore)
  })

  it('does not fire against a consumer that is draining', () => {
    vi.useFakeTimers()
    const { drainFully, produceUntilPaused, subprocess, written } = createWiring()
    produceUntilPaused()

    // A real client drains multi-MB backlogs in well under a second; give it 10ms a pass.
    drainFully(10)
    expect(subprocess.resume).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(STREAM_BACKPRESSURE_STALL_WATCHDOG_MS * 2)
    expect(droppedChars(written)).toBe(0)
    expect(subprocess.pause).toHaveBeenCalledOnce()
  })

  it('clears the watchdog when the stream socket closes', () => {
    vi.useFakeTimers()
    const { batcher, produceUntilPaused, subprocess, written } = createWiring()
    produceUntilPaused()

    // What onStreamDisconnected does once keepalive probes fail and the peer's socket closes.
    batcher.clear('client')
    expect(subprocess.resume).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(STREAM_BACKPRESSURE_STALL_WATCHDOG_MS * 2)
    expect(droppedChars(written)).toBe(0)
    expect(subprocess.pause).toHaveBeenCalledOnce()
  })
})
