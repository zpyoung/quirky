import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelPendingHostCredentialCleanup,
  loadPendingHostCredentialCleanup,
  loadPendingHostCredentialCleanupIds,
  recordHostCredentialCleanupIntent,
  resetHostCredentialCleanupForTests,
  retryPendingHostCredentialCleanups,
  scheduleHostCredentialCleanup,
  subscribePendingHostCredentialCleanup
} from './host-credential-cleanup'

const asyncStorageMock = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn()
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: asyncStorageMock
}))

const PENDING_STORAGE_KEY = 'quirky:pending-host-credential-cleanups'
let storedPendingIds: string[]
let readShouldFail = false

/** A native delete that stays in flight until the test resolves it. */
function stalledDelete() {
  let finish!: () => void
  const native = new Promise<void>((resolve) => (finish = resolve))
  return { deleteCredential: vi.fn(() => native), finish }
}

async function expectPendingIds(ids: string[]): Promise<void> {
  await expect(loadPendingHostCredentialCleanupIds()).resolves.toEqual(ids)
}

function waitForPendingIds(ids: string[]): Promise<void> {
  return vi.waitFor(() => expectPendingIds(ids))
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('host credential cleanup', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    resetHostCredentialCleanupForTests()
    storedPendingIds = []
    readShouldFail = false
    asyncStorageMock.getItem.mockImplementation(async (key: string) => {
      if (key !== PENDING_STORAGE_KEY) {
        return null
      }
      if (readShouldFail) {
        throw new Error('async storage unavailable')
      }
      return JSON.stringify(storedPendingIds)
    })
    asyncStorageMock.setItem.mockImplementation(async (key: string, raw: string) => {
      if (key === PENDING_STORAGE_KEY) {
        storedPendingIds = JSON.parse(raw)
      }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    resetHostCredentialCleanupForTests()
  })

  it('clears the durable intent after a successful cleanup', async () => {
    const deleteCredential = vi.fn().mockResolvedValue(undefined)

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 20)
    await waitForPendingIds([])
    expect(deleteCredential).toHaveBeenCalledOnce()
  })

  it('records cleanup intent without starting native deletion', async () => {
    await recordHostCredentialCleanupIntent('host-1')

    await expectPendingIds(['host-1'])
  })

  it('persists cleanup intent before a rejected delete for manual retry', async () => {
    const deleteCredential = vi.fn().mockRejectedValue(new Error('keychain unavailable'))
    const listener = vi.fn()
    const unsubscribe = subscribePendingHostCredentialCleanup(listener)

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 20)
    await vi.waitFor(() => expect(deleteCredential).toHaveBeenCalledOnce())
    await expectPendingIds(['host-1'])
    expect(listener).toHaveBeenCalled()
    unsubscribe()
  })

  it('cancels stale cleanup intent after replacement publication', async () => {
    const deleteCredential = vi.fn().mockRejectedValue(new Error('superseded'))

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 20)
    await vi.waitFor(() => expect(deleteCredential).toHaveBeenCalledOnce())
    await expectPendingIds(['host-1'])

    await cancelPendingHostCredentialCleanup('host-1')

    await expectPendingIds([])
  })

  it('records intent before a stalled delete times out', async () => {
    vi.useFakeTimers()
    const deleteCredential = vi.fn(() => new Promise<void>(() => undefined))

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 3_000)
    await flushMicrotasks()
    await expectPendingIds(['host-1'])

    await vi.advanceTimersByTimeAsync(3_000)
    await expectPendingIds(['host-1'])
    expect(deleteCredential).toHaveBeenCalledOnce()
  })

  it('clears a timed-out pending entry when the native delete later succeeds', async () => {
    vi.useFakeTimers()
    const { deleteCredential, finish } = stalledDelete()

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 3_000)
    await flushMicrotasks()
    expect(deleteCredential).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(3_000)
    await expectPendingIds(['host-1'])

    finish()
    await waitForPendingIds([])
  })

  it('joins a concurrently observed delete instead of stacking native calls', async () => {
    const { deleteCredential, finish } = stalledDelete()

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 1_000)
    await vi.waitFor(() => expect(deleteCredential).toHaveBeenCalledOnce())
    const readsBeforeSecondAttempt = asyncStorageMock.getItem.mock.calls.length
    await scheduleHostCredentialCleanup('host-1', deleteCredential, 1_000)
    await vi.waitFor(() => {
      expect(asyncStorageMock.getItem.mock.calls.length).toBeGreaterThan(readsBeforeSecondAttempt)
    })
    await flushMicrotasks()
    expect(deleteCredential).toHaveBeenCalledOnce()

    finish()
    await waitForPendingIds([])
  })

  it('starts a fresh native attempt when the user retries after a timeout', async () => {
    vi.useFakeTimers()
    const deleteCredential = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>(() => undefined))
      .mockResolvedValueOnce(undefined)

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 3_000)
    await flushMicrotasks()
    expect(deleteCredential).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(3_000)

    await expect(retryPendingHostCredentialCleanups(deleteCredential)).resolves.toEqual({
      clearedCount: 1,
      remainingIds: [],
      storageUnreadable: false
    })
    expect(deleteCredential).toHaveBeenCalledTimes(2)
  })

  it('retries only on an explicit call and clears successful ids', async () => {
    storedPendingIds = ['host-1', 'host-2']
    const deleteCredential = vi
      .fn()
      .mockRejectedValueOnce(new Error('still unavailable'))
      .mockResolvedValue(undefined)

    expect(deleteCredential).not.toHaveBeenCalled()
    await expect(retryPendingHostCredentialCleanups(deleteCredential)).resolves.toEqual({
      clearedCount: 1,
      remainingIds: ['host-1'],
      storageUnreadable: false
    })
    expect(deleteCredential).toHaveBeenCalledTimes(2)
  })

  it('surfaces a fallback handle without clobbering durable ids when the queue write fails', async () => {
    storedPendingIds = ['host-a']
    const deleteCredential = vi.fn().mockRejectedValue(new Error('keychain unavailable'))
    const listener = vi.fn()
    const unsubscribe = subscribePendingHostCredentialCleanup(listener)

    readShouldFail = true
    await scheduleHostCredentialCleanup('host-b', deleteCredential, 20)
    await vi.waitFor(() => expect(deleteCredential).toHaveBeenCalledOnce())
    readShouldFail = false

    // Durable queue is untouched (not clobbered); the failed-to-record host-b is
    // still surfaced via the session-scoped fallback so its orphaned token keeps
    // a retry affordance instead of being silently lost.
    expect(deleteCredential).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalled()
    await expectPendingIds(['host-a', 'host-b'])
    expect(asyncStorageMock.setItem).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('reports storageUnreadable when the durable queue cannot be read', async () => {
    storedPendingIds = ['host-a']

    readShouldFail = true
    await expect(loadPendingHostCredentialCleanup()).resolves.toEqual({
      ids: [],
      storageUnreadable: true
    })
  })

  it('clears the fallback handle once the native delete finally succeeds', async () => {
    const { deleteCredential, finish } = stalledDelete()

    readShouldFail = true
    await scheduleHostCredentialCleanup('host-b', deleteCredential, 1_000)
    await vi.waitFor(() => expect(deleteCredential).toHaveBeenCalledOnce())
    readShouldFail = false
    await expect(loadPendingHostCredentialCleanup()).resolves.toEqual({
      ids: ['host-b'],
      storageUnreadable: false
    })

    finish()
    await vi.waitFor(async () => {
      await expect(loadPendingHostCredentialCleanup()).resolves.toEqual({
        ids: [],
        storageUnreadable: false
      })
    })
  })

  it('cleans a new credential when the same host id is paired and removed again', async () => {
    const deleteCredential = vi.fn().mockResolvedValue(undefined)

    await scheduleHostCredentialCleanup('host-1', deleteCredential, 20)
    await waitForPendingIds([])
    await scheduleHostCredentialCleanup('host-1', deleteCredential, 20)
    await vi.waitFor(async () => {
      expect(deleteCredential).toHaveBeenCalledTimes(2)
      await expectPendingIds([])
    })

    expect(deleteCredential).toHaveBeenCalledTimes(2)
    await expectPendingIds([])
  })

  it('soft-loads empty when pending-cleanup storage is malformed', async () => {
    vi.mocked(AsyncStorage.getItem).mockResolvedValueOnce('{')

    await expectPendingIds([])
  })
})
