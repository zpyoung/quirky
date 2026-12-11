import { afterEach, expect, it, vi } from 'vitest'
import { FederationRelayScheduler } from './federation-relay-scheduler'

afterEach(() => {
  vi.useRealTimers()
})

it('backs an offline worker off without delaying healthy workers, then delivers on verification', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  const received: string[] = []
  const failedAt: number[] = []
  let offline = true
  const scheduler = new FederationRelayScheduler(async (_dispatchId, environmentId) => {
    if (environmentId === 'offline' && offline) {
      failedAt.push(Date.now())
      return 'failed'
    }
    received.push(environmentId)
    return 'synced'
  })
  try {
    scheduler.ensure('a', 'offline', false)
    scheduler.ensure('b', 'healthy', false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(failedAt).toEqual([0, 2_000])
    expect(received).toEqual(Array.from({ length: 6 }, () => 'healthy'))

    offline = false
    scheduler.environmentVerified('offline')
    await vi.advanceTimersByTimeAsync(0)
    expect(received.at(-1)).toBe('offline')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(received.filter((host) => host === 'offline')).toHaveLength(2)
  } finally {
    scheduler.reset()
  }
})

it('re-arms immediately after a failure already in flight without resetting its cooldown', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  const blocked = Promise.withResolvers<void>()
  const attemptedAt: number[] = []
  const scheduler = new FederationRelayScheduler(async () => {
    attemptedAt.push(Date.now())
    if (attemptedAt.length === 1) {
      await blocked.promise
    }
    return 'failed'
  })
  try {
    scheduler.ensure('dispatch', 'host', false)
    scheduler.ensure('dispatch', 'host', true)
    await vi.advanceTimersByTimeAsync(100)
    expect(attemptedAt).toEqual([0])
    blocked.resolve()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(attemptedAt).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(attemptedAt).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(attemptedAt).toHaveLength(3)
  } finally {
    scheduler.reset()
  }
})
