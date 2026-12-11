import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserGuestIdleDiscardRequest } from '../../shared/browser-guest-discard-protection'
import { readBrowserMemorySaverPolicy } from '../../shared/browser-memory-saver'
import {
  createBrowserPageIdleDiscard,
  IDLE_DISCARD_RETRY_MS,
  URGENT_HIDDEN_MS
} from './browser-page-idle-discard'
import type { SystemMemoryLevel } from '../memory/system-memory-pressure'

const HOUR = 60 * 60_000

function setup(overrides: { canFree?: () => boolean } = {}) {
  let level: SystemMemoryLevel = 'none'
  let awake = true
  const sources = {
    now: () => Date.now(),
    awake: () => awake,
    memoryLevel: () => level,
    canFree: overrides.canFree ?? (() => true)
  }
  const scheduler = createBrowserPageIdleDiscard(sources)
  scheduler.configure(readBrowserMemorySaverPolicy({ browserMemorySaverHours: 4 }))
  const requests: BrowserGuestIdleDiscardRequest[] = []
  const send = (request: BrowserGuestIdleDiscardRequest): void => {
    requests.push(request)
  }
  const report = (visible: boolean | null, generation: number, pageId = 'page-1'): void => {
    scheduler.report({ browserPageId: pageId, webContentsId: 7, generation, visible }, 1, send)
  }
  return {
    scheduler,
    requests,
    report,
    setLevel: (next: SystemMemoryLevel) => (level = next),
    setAwake: (next: boolean) => (awake = next)
  }
}

describe('browser page idle discard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks the pane to free a page once it has been hidden for the configured hours', () => {
    const { scheduler, requests, report } = setup()
    report(false, 1)
    vi.advanceTimersByTime(4 * HOUR - 1_000)
    expect(requests).toHaveLength(0)
    vi.advanceTimersByTime(2_000)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ browserPageId: 'page-1', webContentsId: 7, generation: 1 })
    scheduler.dispose()
  })

  it('restarts the clock when the page is shown again', () => {
    const { scheduler, requests, report } = setup()
    report(false, 1)
    vi.advanceTimersByTime(3 * HOUR)
    report(true, 2)
    report(false, 3)
    vi.advanceTimersByTime(4 * HOUR - 1)
    expect(requests).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ browserPageId: 'page-1', generation: 3 })
    scheduler.dispose()
  })

  it('never frees a page whose visibility is unknown, or while Memory Saver is off', () => {
    const { scheduler, requests, report } = setup()
    report(null, 1)
    report(false, 2, 'page-2')
    scheduler.configure(
      readBrowserMemorySaverPolicy({ browserGuestWorktreeRetentionBudget: false })
    )
    vi.advanceTimersByTime(10 * HOUR)
    expect(requests).toHaveLength(0)
    scheduler.dispose()
  })

  it('retries a protected or refused page after the retry window, not at once', () => {
    let canFree = false
    const { scheduler, requests, report } = setup({ canFree: () => canFree })
    report(false, 1)
    vi.advanceTimersByTime(4 * HOUR + 1_000)
    expect(requests).toHaveLength(0)
    canFree = true
    vi.advanceTimersByTime(IDLE_DISCARD_RETRY_MS + 1_000)
    expect(requests).toHaveLength(1)
    scheduler.refuse('page-1', 7, requests[0].policyToken)
    vi.advanceTimersByTime(IDLE_DISCARD_RETRY_MS / 2)
    expect(requests).toHaveLength(1)
    vi.advanceTimersByTime(IDLE_DISCARD_RETRY_MS)
    expect(requests).toHaveLength(2)
    scheduler.dispose()
  })

  it('applies a changed idle time to pages that are already hidden', () => {
    const { scheduler, requests, report } = setup()
    report(false, 1)
    vi.advanceTimersByTime(2 * HOUR)
    scheduler.configure(readBrowserMemorySaverPolicy({ browserMemorySaverHours: 1 }))
    vi.advanceTimersByTime(1_000)
    expect(requests).toHaveLength(1)
    scheduler.dispose()
  })

  it('frees the oldest hidden page early only under critical memory pressure', () => {
    const { scheduler, requests, report, setLevel } = setup()
    report(false, 1)
    vi.advanceTimersByTime(URGENT_HIDDEN_MS + 60_000)
    expect(requests).toHaveLength(0)
    setLevel('moderate')
    vi.advanceTimersByTime(60_000)
    expect(requests).toHaveLength(0)
    setLevel('critical')
    vi.advanceTimersByTime(60_000)
    expect(requests).toHaveLength(1)
    scheduler.dispose()
  })

  it('does not count time the Mac was asleep as awake time', () => {
    const { scheduler, requests, report, setAwake } = setup()
    report(false, 1)
    setAwake(false)
    vi.advanceTimersByTime(8 * HOUR)
    expect(requests).toHaveLength(0)
    scheduler.dispose()
  })

  it('ignores a refusal that belongs to an older request', () => {
    const { scheduler, requests, report } = setup()
    report(false, 1)
    vi.advanceTimersByTime(4 * HOUR + 1_000)
    const stale = { ...requests[0].policyToken, attempt: requests[0].policyToken.attempt + 5 }
    scheduler.refuse('page-1', 7, stale)
    vi.advanceTimersByTime(IDLE_DISCARD_RETRY_MS + 1_000)
    expect(requests).toHaveLength(1)
    scheduler.dispose()
  })

  it('does not free a guest whose visibility or native protection changed before the reply', () => {
    let canFree = true
    const { scheduler, requests, report } = setup({ canFree: () => canFree })
    const free = vi.fn(() => true)
    report(false, 1)
    vi.advanceTimersByTime(4 * HOUR + 1_000)
    report(true, 2)
    expect(scheduler.accept(requests[0], free)).toBe(false)
    report(false, 3)
    vi.advanceTimersByTime(4 * HOUR + 1_000)
    canFree = false
    expect(scheduler.accept(requests[1], free)).toBe(false)
    expect(free).not.toHaveBeenCalled()
    canFree = true
    vi.advanceTimersByTime(IDLE_DISCARD_RETRY_MS + 1_000)
    expect(scheduler.accept(requests[2], free)).toBe(true)
    expect(scheduler.accept(requests[2], free)).toBe(false)
    expect(free).toHaveBeenCalledTimes(1)
    scheduler.dispose()
  })
})
