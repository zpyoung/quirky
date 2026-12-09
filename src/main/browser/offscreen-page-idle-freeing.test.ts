import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { rendererPublicationThrottle } from '../window/renderer-publication-throttle'
import { memorySaverIdleMs, OffscreenPageIdleClock } from './offscreen-page-idle-freeing'

const HOUR = 60 * 60_000

function fakeContents() {
  const emitter = new EventEmitter()
  const contents = Object.assign(emitter, {
    isDestroyed: () => false,
    setBackgroundThrottling: vi.fn(),
    capturePage: vi.fn(async () => null)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the clock only uses events, destroyed state and the throttle target surface.
  return { contents, webContents: contents as unknown as WebContents }
}

describe('serve page idle freeing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('follows the Memory Saver switch and hours', () => {
    expect(memorySaverIdleMs(undefined)).toBe(4 * HOUR)
    expect(memorySaverIdleMs({ browserMemorySaverHours: 2 })).toBe(2 * HOUR)
    expect(memorySaverIdleMs({ browserGuestWorktreeRetentionBudget: false })).toBe(0)
  })

  it('fires once a page has gone the idle time without a lease', () => {
    const { webContents } = fakeContents()
    const onIdle = vi.fn()
    const clock = new OffscreenPageIdleClock(() => HOUR)
    clock.track('page-1', webContents, onIdle)
    vi.advanceTimersByTime(HOUR - 1_000)
    expect(onIdle).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(onIdle).toHaveBeenCalledTimes(1)
    clock.untrack('page-1')
  })

  it('starts the idle time over after a command or capture lease ends', () => {
    const { webContents } = fakeContents()
    const onIdle = vi.fn()
    const clock = new OffscreenPageIdleClock(() => HOUR)
    clock.track('page-1', webContents, onIdle)
    vi.advanceTimersByTime(HOUR / 2)
    const release = rendererPublicationThrottle.acquire(webContents)
    vi.advanceTimersByTime(HOUR)
    expect(onIdle).not.toHaveBeenCalled()
    release()
    vi.advanceTimersByTime(HOUR - 1_000)
    expect(onIdle).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(onIdle).toHaveBeenCalledTimes(1)
    clock.untrack('page-1')
  })

  it('never fires while Memory Saver is off', () => {
    const { webContents } = fakeContents()
    const onIdle = vi.fn()
    const clock = new OffscreenPageIdleClock(() => 0)
    clock.track('page-1', webContents, onIdle)
    vi.advanceTimersByTime(24 * HOUR)
    expect(onIdle).not.toHaveBeenCalled()
    clock.untrack('page-1')
  })
})
