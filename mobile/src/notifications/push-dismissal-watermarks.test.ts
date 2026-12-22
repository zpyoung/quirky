import { beforeEach, expect, it, vi } from 'vitest'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { deferredPromise } from '../test-support/deferred-promise'
import { deviceStorage } from './push-world.test-fixture'
vi.mock('@react-native-async-storage/async-storage', async () =>
  (await import('./push-world.test-fixture')).deviceStorageStub()
)
import {
  rememberPushDismissal,
  rememberPushDismissals,
  wasPushDismissed
} from './push-dismissal-watermarks'
const payload = {
  hostFingerprint: 'host-a',
  notificationEpoch: 'epoch-a',
  notificationId: 'note',
  notificationSeq: 2
}
beforeEach(() => {
  deviceStorage.clear()
  vi.mocked(AsyncStorage.getItem)
    .mockReset()
    .mockImplementation(async (key) => deviceStorage.get(key) ?? null)
  vi.useRealTimers()
})

it('persists dismissal through restart while preserving newer alerts and other hosts or epochs', async () => {
  await rememberPushDismissal(payload)
  vi.resetModules()
  const restarted = await import('./push-dismissal-watermarks')
  expect(await restarted.wasPushDismissed({ ...payload, notificationSeq: 1 })).toBe(true)
  expect(await restarted.wasPushDismissed({ ...payload, notificationSeq: 3 })).toBe(false)
  expect(await restarted.wasPushDismissed({ ...payload, hostFingerprint: 'host-b' })).toBe(false)
  expect(await restarted.wasPushDismissed({ ...payload, notificationEpoch: 'epoch-b' })).toBe(false)
})

it('serializes concurrent dismissals and never lowers a watermark', async () => {
  await Promise.all([
    rememberPushDismissal({ ...payload, notificationSeq: 5 }),
    rememberPushDismissal(payload),
    rememberPushDismissal({ ...payload, notificationId: 'other' })
  ])
  expect(await wasPushDismissed({ ...payload, notificationSeq: 5 })).toBe(true)
  expect(await wasPushDismissed({ ...payload, notificationId: 'other' })).toBe(true)
})

it('merges batched and concurrent fences without lowering duplicates or accepting invalid ones', async () => {
  await rememberPushDismissal({ ...payload, notificationSeq: 5 })
  await Promise.all([
    rememberPushDismissals([
      payload,
      { ...payload, notificationSeq: 4 },
      { ...payload, notificationId: 'other' },
      { ...payload, notificationId: 'invalid', notificationSeq: -1 }
    ]),
    rememberPushDismissal({ ...payload, notificationSeq: 7 })
  ])
  expect(await wasPushDismissed({ ...payload, notificationSeq: 7 })).toBe(true)
  expect(await wasPushDismissed({ ...payload, notificationSeq: 8 })).toBe(false)
  expect(await wasPushDismissed({ ...payload, notificationId: 'other' })).toBe(true)
  expect(await wasPushDismissed({ ...payload, notificationId: 'invalid' })).toBe(false)
})

it('does no storage work for an empty or entirely invalid batch', async () => {
  await rememberPushDismissals([])
  await rememberPushDismissals([{ ...payload, notificationEpoch: undefined }])
  expect(AsyncStorage.getItem).not.toHaveBeenCalled()
})

it('expires retained metadata and ignores unversioned dismissals', async () => {
  vi.useFakeTimers()
  await rememberPushDismissal(payload)
  vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000)
  expect(await wasPushDismissed(payload)).toBe(false)
  await rememberPushDismissal({ ...payload, notificationEpoch: undefined })
  expect(await wasPushDismissed(payload)).toBe(false)
})

it('joins an overtaking JavaScript write before retrying a delayed negative snapshot', async () => {
  const read = deferredPromise<void>()
  vi.mocked(AsyncStorage.getItem).mockImplementationOnce(async (key) => {
    const snapshot = deviceStorage.get(key) ?? null
    await read.promise
    return snapshot
  })
  const pending = wasPushDismissed(payload)
  await vi.waitFor(() => expect(AsyncStorage.getItem).toHaveBeenCalled())
  await rememberPushDismissal(payload)
  read.resolve()
  expect(await pending).toBe(true)
  expect(AsyncStorage.getItem).toHaveBeenCalledTimes(3)
  expect(await wasPushDismissed({ ...payload, notificationSeq: 3 })).toBe(false)
})

it.each([1, 3])('retains live dismissals beyond 512 entries across %i hosts', async (hosts) => {
  for (let index = 0; index < 520; index++) {
    await rememberPushDismissal({
      ...payload,
      hostFingerprint: `host-${index % hosts}`,
      notificationId: `note-${index}`
    })
  }
  vi.resetModules()
  const restarted = await import('./push-dismissal-watermarks')
  for (const index of [0, 1, 519]) {
    const alert = {
      ...payload,
      hostFingerprint: `host-${index % hosts}`,
      notificationId: `note-${index}`
    }
    expect(await restarted.wasPushDismissed(alert)).toBe(true)
    expect(await restarted.wasPushDismissed({ ...alert, notificationSeq: 3 })).toBe(false)
  }
})
