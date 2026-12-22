import { beforeEach, expect, it, vi } from 'vitest'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { nativePushDismissal } from './native-push-dismissal'
import {
  rememberPushDismissal,
  rememberPushDismissals,
  wasPushDismissed
} from './push-dismissal-watermarks'
import { foregroundNotificationBehavior } from './push-receive'
import { loadNotificationDeliveryPreferences } from './notification-delivery-preferences'
import { deferredPromise } from '../test-support/deferred-promise'
import { deviceStorage } from './push-world.test-fixture'

const nativeLedger = vi.hoisted(() => new Map<string, number>())
vi.mock('./native-push-dismissal', () => ({
  nativePushDismissal: {
    rememberAll: vi.fn(async (payloads) => {
      for (const payload of payloads) {
        const key = JSON.stringify([
          payload.hostFingerprint,
          payload.notificationEpoch,
          payload.notificationId
        ])
        nativeLedger.set(key, Math.max(nativeLedger.get(key) ?? 0, payload.notificationSeq))
      }
    }),
    wasDismissed: vi.fn(
      async (payload) =>
        (nativeLedger.get(
          JSON.stringify([
            payload.hostFingerprint,
            payload.notificationEpoch,
            payload.notificationId
          ])
        ) ?? -1) >= payload.notificationSeq
    )
  }
}))
vi.mock('@react-native-async-storage/async-storage', async () =>
  (await import('./push-world.test-fixture')).deviceStorageStub()
)
vi.mock('expo-notifications', () => ({ getPresentedNotificationsAsync: async () => [] }))
vi.mock('../transport/host-store', () => ({ loadHostCatalog: async () => [{ id: 'host' }] }))
vi.mock('./push-host-fingerprint', () => ({ resolveHostIdForFingerprint: () => 'host' }))
vi.mock('../storage/preferences', () => ({
  loadPushNotificationsEnabled: async () => true
}))
vi.mock('./notification-viewing-policy', () => ({
  shouldSuppressNotificationWhileViewing: () => false
}))
vi.mock('./notification-delivery-preferences', () => ({
  loadNotificationDeliveryPreferences: vi.fn(async () => ({ sound: true }))
}))

const payload = {
  hostFingerprint: 'abcdefghijklmnop',
  notificationEpoch: 'epoch',
  notificationId: 'note',
  notificationSeq: 20
}
const fence = { ...payload, notificationSeq: 21 }

beforeEach(() => {
  vi.clearAllMocks()
  deviceStorage.clear()
  nativeLedger.clear()
})

it('uses only native storage for iOS dismissal reads and writes', async () => {
  await rememberPushDismissal(fence)
  expect(await wasPushDismissed(payload)).toBe(true)
  expect(await wasPushDismissed({ ...payload, notificationSeq: 22 })).toBe(false)
  expect(await wasPushDismissed({ ...payload, notificationEpoch: 'new-epoch' })).toBe(false)
  expect(AsyncStorage.getItem).not.toHaveBeenCalled()
  expect(AsyncStorage.setItem).not.toHaveBeenCalled()
})

it('keeps a batch in the native ledger and joins it before checking dismissal', async () => {
  const other = { ...fence, notificationId: 'second' }
  const pending = rememberPushDismissals([fence, other])
  const secondDismissed = wasPushDismissed(other)
  await pending
  expect(nativePushDismissal!.rememberAll).toHaveBeenCalledTimes(1)
  expect(await secondDismissed).toBe(true)
  expect(await wasPushDismissed({ ...other, notificationSeq: 22 })).toBe(false)
  expect(AsyncStorage.getItem).not.toHaveBeenCalled()
  expect(AsyncStorage.setItem).not.toHaveBeenCalled()
})

it('rechecks a negative native snapshot overtaken by a dismissal', async () => {
  const read = deferredPromise<boolean>()
  vi.mocked(nativePushDismissal!.wasDismissed).mockReturnValueOnce(read.promise)
  const pending = wasPushDismissed(payload)
  await vi.waitFor(() => expect(nativePushDismissal!.wasDismissed).toHaveBeenCalled())
  await rememberPushDismissal(fence)
  read.resolve(false)
  expect(await pending).toBe(true)
  expect(nativePushDismissal!.wasDismissed).toHaveBeenCalledTimes(2)
})

it('surfaces native write failures without switching storage or poisoning later operations', async () => {
  vi.mocked(nativePushDismissal!.rememberAll).mockRejectedValueOnce(new Error('native failure'))
  await expect(rememberPushDismissal(fence)).rejects.toThrow('native failure')
  expect(AsyncStorage.setItem).not.toHaveBeenCalled()
  await rememberPushDismissal(fence)
  expect(await wasPushDismissed(payload)).toBe(true)
})

it('suppresses presentation when dismissal completes during the handler sound read', async () => {
  type Preferences = Awaited<ReturnType<typeof loadNotificationDeliveryPreferences>>
  const preferences = deferredPromise<Preferences>()
  vi.mocked(loadNotificationDeliveryPreferences).mockReturnValueOnce(preferences.promise)
  const pending = foregroundNotificationBehavior({
    request: {
      identifier: 'foreground-alert',
      trigger: null,
      content: { title: null, subtitle: null, body: null, sound: null, data: { quirky: payload } }
    }
  })
  await vi.waitFor(() => expect(loadNotificationDeliveryPreferences).toHaveBeenCalled())
  await foregroundNotificationBehavior({
    request: { content: { data: { quirky: { ...fence, kind: 'dismiss' } } } }
  })
  expect(await wasPushDismissed(payload)).toBe(true)
  preferences.resolve({ sound: true } as Preferences)
  expect(await pending).toEqual({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false
  })
})
