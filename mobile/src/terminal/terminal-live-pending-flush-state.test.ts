import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import {
  isTerminalLiveInputWithinByteLimit,
  TERMINAL_LIVE_INPUT_MAX_BYTES
} from './terminal-live-input'
import {
  cancelTerminalLivePendingFlush,
  createTerminalLivePendingFlushState,
  queueTerminalLiveControlSend,
  queueTerminalLiveMirrorSend,
  waitForTerminalLivePendingFlush
} from './terminal-live-pending-flush-state'

describe('terminal live pending flush state', () => {
  it('Given no in-flight flush When waiting for the barrier Then allows control input', async () => {
    const state = createTerminalLivePendingFlushState()

    await expect(waitForTerminalLivePendingFlush(state)).resolves.toBe(true)
  })
})

/** Records payloads and holds the first send until `release`; later ones use `rest`. */
function holdFirstSend(rest: (payload: string) => boolean = () => true) {
  const writes: string[] = []
  const first = deferredPromise<boolean>()
  const sender = (_handle: string, payload: string): Promise<boolean> => {
    writes.push(payload)
    return writes.length === 1 ? first.promise : Promise.resolve(rest(payload))
  }
  return { writes, sender, release: (sent = true) => first.resolve(sent) }
}

describe('terminal live mirror send queue', () => {
  it('settles queued input when the sender throws before returning a promise', async () => {
    const state = createTerminalLivePendingFlushState()
    const writes: string[] = []
    const results: Array<boolean | null> = [null, null]
    const sender = (_handle: string, payload: string): Promise<boolean> => {
      writes.push(payload)
      if (writes.length === 1) {
        throw new Error('transport unavailable')
      }
      return Promise.resolve(true)
    }
    void queueTerminalLiveMirrorSend(state, 'terminal-1', 'first', sender).then((sent) => {
      results[0] = sent
    })
    void queueTerminalLiveMirrorSend(state, 'terminal-1', 'second', sender).then((sent) => {
      results[1] = sent
    })

    await waitForTerminalLivePendingFlush(state)

    expect(results).toEqual([false, true])
    expect(writes).toEqual(['first', 'second'])
    expect(state.activeRequests).toEqual([])
    expect(state.pendingBatches).toEqual([])
    await expect(queueTerminalLiveMirrorSend(state, 'terminal-1', 'fresh', sender)).resolves.toBe(
      true
    )
  })

  it.each(['a', '😀'])(
    'keeps coalesced %s input within the live sender byte limit',
    async (glyph) => {
      const state = createTerminalLivePendingFlushState()
      const received: string[] = []
      const { writes, sender, release } = holdFirstSend((payload) => {
        const accepted = isTerminalLiveInputWithinByteLimit(payload)
        if (accepted) {
          received.push(payload)
        }
        return accepted
      })
      const part = glyph.repeat(
        TERMINAL_LIVE_INPUT_MAX_BYTES / 2 / new TextEncoder().encode(glyph).length
      )
      const first = queueTerminalLiveMirrorSend(state, 'terminal-1', 'held', sender)
      const queued = Array.from({ length: 3 }, () =>
        queueTerminalLiveMirrorSend(state, 'terminal-1', part, sender)
      )
      release()
      await expect(Promise.all([first, ...queued])).resolves.toEqual([true, true, true, true])
      expect(received.join('')).toBe(part.repeat(3))
      expect(writes).toHaveLength(3)
      expect(writes.every((payload) => isTerminalLiveInputWithinByteLimit(payload))).toBe(true)
    }
  )

  it('Given high RTT When more input queues Then pending bytes share one follow-up send', async () => {
    const state = createTerminalLivePendingFlushState()
    const { writes, sender, release } = holdFirstSend()

    const sends = ['a', 'b', 'c'].map((payload) =>
      queueTerminalLiveMirrorSend(state, 'terminal-1', payload, sender)
    )
    await Promise.resolve()

    expect(writes).toEqual(['a'])
    release()
    await expect(Promise.all(sends)).resolves.toEqual([true, true, true])
    expect(writes).toEqual(['a', 'bc'])
  })

  it('Given a failed previous send When a mirror send queues Then it still runs in order', async () => {
    const state = createTerminalLivePendingFlushState()
    const order: string[] = []
    const first = queueTerminalLiveMirrorSend(state, 'terminal-1', 'first', async () => {
      order.push('first')
      return false
    })

    const second = queueTerminalLiveMirrorSend(state, 'terminal-1', 'second', async () => {
      order.push('second')
      return true
    })

    await expect(first).resolves.toBe(false)
    await expect(second).resolves.toBe(true)
    expect(order).toEqual(['first', 'second'])
  })

  it('Given a throwing send When a mirror send queues Then the promise resolves false and the chain continues', async () => {
    const state = createTerminalLivePendingFlushState()
    const first = queueTerminalLiveMirrorSend(state, 'terminal-1', 'first', async () => {
      throw new Error('boom')
    })

    const second = queueTerminalLiveMirrorSend(state, 'terminal-1', 'second', async () => true)

    await expect(first).resolves.toBe(false)
    await expect(second).resolves.toBe(true)
  })

  it('batches repeated controls behind an in-flight send, apart from the text before them', async () => {
    const state = createTerminalLivePendingFlushState()
    const { writes, sender, release } = holdFirstSend()
    const text = queueTerminalLiveMirrorSend(state, 'terminal-1', 'ls', sender)
    void queueTerminalLiveMirrorSend(state, 'terminal-1', ' -la', sender)
    const controls = ['\x1b[A', '\x1b[A', '\r'].map((bytes) =>
      queueTerminalLiveControlSend(state, 'terminal-1', bytes, sender)
    )

    release()

    await expect(text).resolves.toBe(true)
    await expect(Promise.all(controls)).resolves.toEqual([true, true, true])
    expect(writes).toEqual(['ls', ' -la', '\x1b[A\x1b[A\r'])
  })

  it('Given a settled mirror send When it was the newest Then the state resets to null', async () => {
    const state = createTerminalLivePendingFlushState()

    await queueTerminalLiveMirrorSend(state, 'terminal-1', 'payload', async () => true)
    await Promise.resolve()

    expect(state.current).toBeNull()
  })

  it('cancels flush waiters before the retired transport acknowledges', async () => {
    const state = createTerminalLivePendingFlushState()
    const retiredSend = deferredPromise<boolean>()
    const freshSend = deferredPromise<boolean>()
    const retired = queueTerminalLiveMirrorSend(state, 'retired', 'old', () => retiredSend.promise)
    let controlResult: boolean | null = null
    const control = waitForTerminalLivePendingFlush(state).then((sent) => {
      controlResult = sent
    })

    cancelTerminalLivePendingFlush(state)
    const fresh = queueTerminalLiveMirrorSend(state, 'fresh', 'new', () => freshSend.promise)
    const freshBarrier = waitForTerminalLivePendingFlush(state)
    try {
      await vi.waitFor(() => expect(controlResult).toBe(false))
      await expect(retired).resolves.toBe(false)
      retiredSend.resolve(true)
      await Promise.resolve()
      expect(state.current).toBe(freshBarrier)
      cancelTerminalLivePendingFlush(state)
      await expect(freshBarrier).resolves.toBe(false)
      await expect(fresh).resolves.toBe(false)
    } finally {
      retiredSend.resolve(true)
      freshSend.resolve(true)
      await control
    }
  })

  it('Given queued input When the queue is cancelled Then unsent input is dropped', async () => {
    const state = createTerminalLivePendingFlushState()
    const { sender, release } = holdFirstSend()
    const active = queueTerminalLiveMirrorSend(state, 'terminal-1', 'a', sender)
    const pending = queueTerminalLiveMirrorSend(state, 'terminal-1', 'b', sender)

    cancelTerminalLivePendingFlush(state)

    await expect(Promise.all([active, pending])).resolves.toEqual([false, false])
    expect(state.current).toBeNull()
    release()
  })
})
