import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { DictationSetupPollController } from './dictation-setup-poll-controller'

const POLL_INTERVAL_MS = 1500

async function flushPromises(): Promise<void> {
  // the follow-up refresh on resume is several microtask hops deep
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

/** A poller that is polling, visible and foregrounded. */
function startPoller(refresh: () => Promise<boolean>) {
  const poller = new DictationSetupPollController(refresh, POLL_INTERVAL_MS)
  poller.setPolling(true)
  poller.setVisible(true)
  poller.setForeground(true)
  return poller
}

/** A refresh whose replies the test settles by hand, counting how many ran at once. */
function heldRefresh() {
  const requests = [
    deferredPromise<boolean>(),
    deferredPromise<boolean>(),
    deferredPromise<boolean>()
  ]
  let active = 0
  const flight = { max: 0 }
  const refresh = vi.fn(() => {
    const request = requests[refresh.mock.calls.length - 1]
    active += 1
    flight.max = Math.max(flight.max, active)
    return request.promise.finally(() => {
      active -= 1
    })
  })
  return { requests, flight, refresh }
}

describe('DictationSetupPollController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not refresh while hidden, unfocused, or backgrounded', async () => {
    const refresh = vi.fn().mockResolvedValue(true)
    const poller = new DictationSetupPollController(refresh, POLL_INTERVAL_MS)
    poller.setPolling(true)

    poller.setForeground(true)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    expect(refresh).not.toHaveBeenCalled()

    poller.setVisible(true)
    expect(refresh).toHaveBeenCalledOnce()
    await flushPromises()
    poller.setVisible(false)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    expect(refresh).toHaveBeenCalledOnce()

    poller.setVisible(true)
    expect(refresh).toHaveBeenCalledTimes(2)
    await flushPromises()
    poller.setForeground(false)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    expect(refresh).toHaveBeenCalledTimes(2)

    poller.dispose()
  })

  it('keeps slow refreshes single-flight and waits a full delay after each response', async () => {
    const { requests, flight, refresh } = heldRefresh()
    const poller = startPoller(refresh)

    expect(refresh).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4)
    expect(refresh).toHaveBeenCalledOnce()

    requests[0].resolve(true)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(refresh).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4)
    expect(refresh).toHaveBeenCalledTimes(2)

    requests[1].resolve(true)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1)
    expect(refresh).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(3)
    expect(flight.max).toBe(1)

    requests[2].resolve(false)
    await flushPromises()
    poller.dispose()
  })

  it('coalesces an immediate resume refresh behind a slow request', async () => {
    const { requests, flight, refresh } = heldRefresh()
    const poller = startPoller(refresh)

    poller.setForeground(false)
    poller.setForeground(true)
    expect(refresh).toHaveBeenCalledOnce()

    requests[0].resolve(true)
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(flight.max).toBe(1)

    requests[1].resolve(false)
    await flushPromises()
    poller.dispose()
  })

  it('refreshes immediately when visibility or foreground eligibility resumes', async () => {
    const refresh = vi.fn().mockResolvedValue(true)
    const poller = startPoller(refresh)
    expect(refresh).toHaveBeenCalledOnce()
    await flushPromises()

    poller.setForeground(false)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    poller.setForeground(true)
    expect(refresh).toHaveBeenCalledTimes(2)
    await flushPromises()

    poller.setVisible(false)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    poller.setVisible(true)
    expect(refresh).toHaveBeenCalledTimes(3)

    poller.dispose()
  })

  it('stops after setup leaves the download or extraction lifecycle', async () => {
    const refresh = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const poller = startPoller(refresh)
    await flushPromises()

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(refresh).toHaveBeenCalledTimes(2)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)

    poller.dispose()
  })

  it('does not resurrect polling when an in-flight refresh resolves true after setPolling(false)', async () => {
    const request = deferredPromise<boolean>()
    const refresh = vi.fn(() => request.promise)
    const poller = startPoller(refresh)
    expect(refresh).toHaveBeenCalledOnce()

    poller.setPolling(false)
    request.resolve(true)
    await flushPromises()

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4)
    expect(refresh).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    poller.dispose()
  })
})
