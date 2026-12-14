import { getEventListeners } from 'node:events'
import { expect, it, vi } from 'vitest'
import { waitForServiceReady } from './plugin-service-readiness'

it('retries a warming service promptly and retires each abort listener before probing again', async () => {
  vi.useFakeTimers()
  try {
    const controller = new AbortController()
    const { signal } = controller
    const listeners: number[] = []
    const check = () =>
      waitForServiceReady({
        endpoint: { port: 8000, token: 'test' },
        healthPath: '/health',
        signal,
        fetchImpl: async () => {
          listeners.push(getEventListeners(signal, 'abort').length)
          return new Response(null, { status: listeners.length === 3 ? 200 : 503 })
        }
      })
    const ready = check()
    await vi.advanceTimersByTimeAsync(100)
    expect(listeners).toEqual([0, 0, 0])
    await expect(ready).resolves.toBe('ready')
    const pending = check()
    await vi.advanceTimersByTimeAsync(1)
    controller.abort()
    await expect(pending).resolves.toBe('aborted')
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
