import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createTerminalWriteCoalescer,
  TERMINAL_WRITE_FLUSH_WINDOW_MS,
  TERMINAL_WRITE_MAX_PENDING_UNITS,
  TERMINAL_INTERACTIVE_WRITE_WINDOW_MS,
  TERMINAL_INTERACTIVE_WRITE_DURATION_MS
} from './terminal-write-coalescer'

function createCoalescer() {
  vi.useFakeTimers()
  const delivered: string[] = []
  const coalescer = createTerminalWriteCoalescer((data) => {
    delivered.push(data)
  })
  return { delivered, coalescer }
}

describe('terminal write coalescer', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('delivers the first write after construction synchronously (leading edge)', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')

    // Keystroke echo on an idle terminal must not wait for any timer.
    expect(delivered).toEqual(['a'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('takes the leading edge again after clear()', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')
    coalescer.write('b')
    coalescer.clear()
    coalescer.write('c')

    expect(delivered).toEqual(['a', 'c'])
  })

  it('batches writes inside the trailing window preserving byte order', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')
    coalescer.write('b')
    coalescer.write('c')
    expect(delivered).toEqual(['a'])

    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS)
    expect(delivered).toEqual(['a', 'bc'])
  })

  it('buffers a write landing inside the window even when the buffer is empty', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')
    vi.advanceTimersByTime(40)
    coalescer.write('b')
    expect(delivered).toEqual(['a'])

    // The trailing timer covers only the remainder of the window.
    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS - 40 - 1)
    expect(delivered).toEqual(['a'])
    vi.advanceTimersByTime(1)
    expect(delivered).toEqual(['a', 'b'])
  })

  it('flushes at most once per window for a sustained stream', () => {
    const { delivered, coalescer } = createCoalescer()

    // 200 chunks at 5ms cadence ≈ the desktop runtime's flush rate on a busy PTY.
    for (let i = 0; i < 200; i += 1) {
      coalescer.write(`c${i};`)
      // One timer per chunk would still flush once per window, so bound the timers too.
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
      vi.advanceTimersByTime(5)
    }
    vi.runOnlyPendingTimers()

    const maxFlushes = Math.ceil((200 * 5) / TERMINAL_WRITE_FLUSH_WINDOW_MS) + 1
    expect(delivered.length).toBeLessThanOrEqual(maxFlushes)
    expect(delivered.join('')).toBe(Array.from({ length: 200 }, (_, i) => `c${i};`).join(''))
  })

  it('flushes within one window even when the wall clock jumps backwards mid-stream', () => {
    const { delivered, coalescer } = createCoalescer()
    vi.setSystemTime(100_000)

    coalescer.write('a')
    // Date.now() is not monotonic; an unclamped remainder would stall the stream for the jump.
    vi.setSystemTime(100_000 - 60 * 60 * 1000)
    coalescer.write('b')

    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS)
    expect(delivered).toEqual(['a', 'b'])
  })

  it('flushes immediately when the pending buffer exceeds the size cap', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')
    coalescer.write('x'.repeat(TERMINAL_WRITE_MAX_PENDING_UNITS + 1))

    expect(delivered).toHaveLength(2)
    expect(delivered[1]).toHaveLength(TERMINAL_WRITE_MAX_PENDING_UNITS + 1)
    expect(vi.getTimerCount()).toBe(0)
    vi.runOnlyPendingTimers()
    expect(delivered).toHaveLength(2)
  })

  it('treats write("") as a no-op: no delivery, no buffer append, no timer', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('')
    expect(delivered).toEqual([])
    expect(vi.getTimerCount()).toBe(0)

    coalescer.write('a')
    coalescer.write('')
    coalescer.write('b')
    vi.runOnlyPendingTimers()
    expect(delivered).toEqual(['a', 'b'])
  })

  it('flushNow() delivers the joined pending buffer synchronously and cancels the timer', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')
    coalescer.write('b')
    coalescer.write('c')
    coalescer.flushNow()

    expect(delivered).toEqual(['a', 'bc'])
    expect(vi.getTimerCount()).toBe(0)
    vi.runOnlyPendingTimers()
    expect(delivered).toEqual(['a', 'bc'])
  })

  it('flushNow() with an empty buffer delivers nothing', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.flushNow()
    expect(delivered).toEqual([])
  })

  it('clear() drops pending data without delivering and cancels the timer', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')
    coalescer.write('stale')
    coalescer.clear()

    expect(vi.getTimerCount()).toBe(0)
    vi.runOnlyPendingTimers()
    expect(delivered).toEqual(['a'])
  })

  it('delivers nothing further after a flush is followed by clear()', () => {
    const { delivered, coalescer } = createCoalescer()

    coalescer.write('a')
    coalescer.write('b')
    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS)
    expect(delivered).toEqual(['a', 'b'])

    coalescer.clear()
    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS * 4)
    expect(delivered).toEqual(['a', 'b'])
  })

  it('shortens an existing output wait when a scroll gesture arrives', () => {
    const { delivered, coalescer } = createCoalescer()
    coalescer.write('first')
    vi.advanceTimersByTime(5)
    coalescer.write('response')
    vi.advanceTimersByTime(3)
    coalescer.markInteractive()
    vi.advanceTimersByTime(TERMINAL_INTERACTIVE_WRITE_WINDOW_MS - 8)
    expect(delivered).toEqual(['first', 'response'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not postpone output when gestures repeat faster than one frame', () => {
    const { delivered, coalescer } = createCoalescer()
    coalescer.markInteractive()
    coalescer.write('first')
    for (let i = 0; i < 8; i += 1) {
      coalescer.write(`${i}`)
      coalescer.markInteractive()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(2)
    }
    expect(delivered).toEqual(['first', '01234567'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns sustained unattended output to the original batching window', () => {
    const { delivered, coalescer } = createCoalescer()
    coalescer.markInteractive()
    coalescer.write('gesture')
    vi.advanceTimersByTime(TERMINAL_INTERACTIVE_WRITE_DURATION_MS)
    coalescer.write('idle-leading')
    coalescer.write('idle-trailing')
    vi.advanceTimersByTime(TERMINAL_INTERACTIVE_WRITE_WINDOW_MS)
    expect(delivered).toEqual(['gesture', 'idle-leading'])
    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS - TERMINAL_INTERACTIVE_WRITE_WINDOW_MS)
    expect(delivered).toEqual(['gesture', 'idle-leading', 'idle-trailing'])
  })

  it('clears interactive state and pending output when a document is replaced', () => {
    const { delivered, coalescer } = createCoalescer()
    coalescer.markInteractive()
    coalescer.write('old')
    coalescer.write('stale')
    coalescer.clear()
    coalescer.write('new')
    coalescer.write('new-trailing')
    vi.advanceTimersByTime(TERMINAL_INTERACTIVE_WRITE_WINDOW_MS)
    expect(delivered).toEqual(['old', 'new'])
    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS - TERMINAL_INTERACTIVE_WRITE_WINDOW_MS)
    expect(delivered).toEqual(['old', 'new', 'new-trailing'])
  })

  it('expires interactive batching on a monotonic clock after a wall-clock rollback', () => {
    const { delivered, coalescer } = createCoalescer()
    vi.setSystemTime(100_000)
    coalescer.markInteractive()
    vi.setSystemTime(0)
    vi.advanceTimersByTime(TERMINAL_INTERACTIVE_WRITE_DURATION_MS)
    coalescer.write('first')
    coalescer.write('second')
    vi.advanceTimersByTime(TERMINAL_INTERACTIVE_WRITE_WINDOW_MS)
    expect(delivered).toEqual(['first'])
    vi.advanceTimersByTime(TERMINAL_WRITE_FLUSH_WINDOW_MS - TERMINAL_INTERACTIVE_WRITE_WINDOW_MS)
    expect(delivered).toEqual(['first', 'second'])
  })
})
