import { describe, expect, it, vi } from 'vitest'
import {
  captureOffscreenPage,
  changeOffscreenPageViewport
} from './offscreen-page-viewport-capture-gate'

const offscreenPage = () => ({ isOffscreen: () => true, isDestroyed: () => false })

describe('offscreen viewport capture gate', () => {
  it('shares the native capture deadline across abort and subsequent viewport writes', async () => {
    vi.useFakeTimers()
    try {
      const page = offscreenPage()
      const stalled = Promise.withResolvers<void>()
      const submitted = vi.fn(() => stalled.promise)
      const write = vi.fn(async () => {})
      const first = captureOffscreenPage(page, submitted, { native: true })
      const queued = new AbortController()
      const cancelled = captureOffscreenPage(page, submitted, {
        native: true,
        signal: queued.signal
      })
      const cancelledResult = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
      await vi.advanceTimersByTimeAsync(3500)
      queued.abort()
      await cancelledResult
      const viewport = changeOffscreenPageViewport(page, write)
      await vi.advanceTimersByTimeAsync(499)
      expect(write).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await viewport
      expect(write).toHaveBeenCalledOnce()
      expect(submitted).toHaveBeenCalledOnce()
      await changeOffscreenPageViewport(page, write)
      expect(write).toHaveBeenCalledTimes(2)
      stalled.resolve()
      await first
    } finally {
      vi.useRealTimers()
    }
  })
})
