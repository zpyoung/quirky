import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  acknowledgeWatcherSubscribe as ackSubscribe,
  currentWatcherChild,
  FakeWatcherChild as FakeChild
} from './parcel-watcher-process-test-child'

const { forkMock, existsSyncMock } = vi.hoisted(() => ({
  forkMock: vi.fn(),
  existsSyncMock: vi.fn()
}))

vi.mock('node:child_process', () => ({ fork: forkMock }))
vi.mock('node:fs', () => ({
  existsSync: existsSyncMock,
  mkdtempSync: vi.fn(() => '/tmp/quirky-watcher-canary-health-test'),
  rmSync: vi.fn()
}))

import {
  CANARY_STALL_BACKOFF_INITIAL_MS,
  CANARY_STALL_BACKOFF_MAX_MS
} from './parcel-watcher-delivery-canary'
import { WatcherProcessCrashFuse } from './parcel-watcher-crash-fuse'
import { WatcherDeliveryHealthMonitor } from './parcel-watcher-delivery-health'
import type { WatcherProcessSubscriptionRecord } from './parcel-watcher-process-subscription'
import { createWatcherProcessSupervisor } from './parcel-watcher-process'

describe('watcher delivery stall reporting', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('VITEST', '')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    existsSyncMock.mockReturnValue(true)
    forkMock.mockImplementation(() => new FakeChild())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('asks callers to rescan during a long stall and once more on recovery', async () => {
    const supervisor = createWatcherProcessSupervisor()
    const onOverflow = vi.fn()
    const onDeliveryPaused = vi.fn()
    const subscription = supervisor.subscribe(
      '/repo',
      vi.fn(),
      {},
      { onOverflow, onDeliveryPaused }
    )
    const child = currentWatcherChild(forkMock)
    ackSubscribe(child)
    await subscription

    child.emit('message', { op: 'delivery-health', state: 'stalled' })
    expect(onDeliveryPaused).toHaveBeenCalledExactlyOnceWith(true)
    // A stall shorter than one backoff period is ordinary latency.
    await vi.advanceTimersByTimeAsync(CANARY_STALL_BACKOFF_INITIAL_MS - 1)
    expect(onOverflow).not.toHaveBeenCalled()

    // Rescans back off with the canary: 30 s, then 60, 120, 240, capped at 300.
    const rescanTimes: number[] = []
    onOverflow.mockImplementation(() => rescanTimes.push(Date.now()))
    const stalledAt = Date.now() - (CANARY_STALL_BACKOFF_INITIAL_MS - 1)
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(rescanTimes.map((time) => (time - stalledAt) / 1000)).toEqual([
      30, 90, 210, 450, 750, 1050
    ])

    child.emit('message', { op: 'delivery-health', state: 'healthy' })
    expect(onDeliveryPaused.mock.calls).toEqual([[true], [false]])
    expect(onOverflow).toHaveBeenCalledTimes(7)
    await vi.advanceTimersByTimeAsync(CANARY_STALL_BACKOFF_MAX_MS * 2)
    expect(onOverflow).toHaveBeenCalledTimes(7)
    supervisor.dispose()
  })

  it('does not rescan on a healthy report that follows no stall', async () => {
    const supervisor = createWatcherProcessSupervisor()
    const onOverflow = vi.fn()
    const subscription = supervisor.subscribe('/repo', vi.fn(), {}, { onOverflow })
    const child = currentWatcherChild(forkMock)
    ackSubscribe(child)
    await subscription

    child.emit('message', { op: 'delivery-health', state: 'healthy' })
    await vi.advanceTimersByTimeAsync(5 * CANARY_STALL_BACKOFF_INITIAL_MS)

    expect(onOverflow).not.toHaveBeenCalled()
    supervisor.dispose()
  })
})

describe('WatcherDeliveryHealthMonitor', () => {
  const record = (id: number, onOverflow: () => void): WatcherProcessSubscriptionRecord => ({
    id,
    dir: `/repo-${id}`,
    opts: {},
    callback: vi.fn(),
    hooks: { onOverflow },
    interrupted: false,
    crawlStarted: false
  })

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('ends the stall with one rescan when the canary disarms', async () => {
    const onOverflow = vi.fn()
    const monitor = new WatcherDeliveryHealthMonitor(
      new Map([[1, record(1, onOverflow)]]),
      new WatcherProcessCrashFuse()
    )
    monitor.childStarted()
    monitor.update('stalled')
    await vi.advanceTimersByTimeAsync(CANARY_STALL_BACKOFF_INITIAL_MS)
    expect(onOverflow).toHaveBeenCalledOnce()

    monitor.update('unknown')
    expect(onOverflow).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(onOverflow).toHaveBeenCalledTimes(2)
  })

  it('parks rescans without live subscriptions and re-arms before delivery recovers', async () => {
    const onOverflow = vi.fn()
    const records = new Map([[1, record(1, onOverflow)]])
    const monitor = new WatcherDeliveryHealthMonitor(records, new WatcherProcessCrashFuse())
    monitor.childStarted()
    monitor.update('stalled')
    records.clear()

    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(vi.getTimerCount()).toBe(0)

    const joining = record(1, onOverflow)
    records.set(1, joining)
    monitor.subscriptionReady(joining)
    await vi.advanceTimersByTimeAsync(CANARY_STALL_BACKOFF_INITIAL_MS)
    expect(onOverflow).toHaveBeenCalledOnce()

    monitor.update('healthy')
    expect(onOverflow).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores reports before a child starts and after disposal', async () => {
    const onOverflow = vi.fn()
    const monitor = new WatcherDeliveryHealthMonitor(
      new Map([[1, record(1, onOverflow)]]),
      new WatcherProcessCrashFuse()
    )
    monitor.update('stalled')
    await vi.advanceTimersByTimeAsync(CANARY_STALL_BACKOFF_INITIAL_MS)
    expect(vi.getTimerCount()).toBe(0)

    monitor.childStarted()
    monitor.dispose()
    monitor.update('stalled')
    await vi.advanceTimersByTimeAsync(CANARY_STALL_BACKOFF_INITIAL_MS)
    expect(onOverflow).not.toHaveBeenCalled()
  })
})
