import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Notifications from 'expo-notifications'
import { loadHostCatalog } from '../transport/host-store'
import { dismissHostPushNotification } from './push-socket-dismissal'
import { dismissPresentedPushNotification } from './push-tray-dismissal'
import { HOST_A, presentedPush } from './push-world.test-fixture'

vi.mock('../transport/host-store', () => ({ loadHostCatalog: vi.fn() }))
vi.mock('expo-notifications', () => ({
  getPresentedNotificationsAsync: vi.fn(),
  dismissNotificationAsync: vi.fn()
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(Notifications.dismissNotificationAsync).mockResolvedValue(undefined)
})

const dismissed = () =>
  vi.mocked(Notifications.dismissNotificationAsync).mock.calls.map(([id]) => id)

function showInTray(...entries: ReturnType<typeof presentedPush>[]) {
  vi.mocked(Notifications.getPresentedNotificationsAsync).mockResolvedValue(entries as never)
}

describe('dismissPresentedPushNotification', () => {
  it('dismisses only the tray entries whose push payload carries the same notification id', async () => {
    showInTray(
      presentedPush('tray-1', {
        quirky: { hostFingerprint: 'fp0123456789abcd', notificationId: 'agent:one' }
      }),
      presentedPush('tray-2', {
        quirky: { hostFingerprint: 'fp0123456789abcd', notificationId: 'agent:two' }
      }),
      presentedPush('other-host', { hostFingerprint: 'another-host', notificationId: 'agent:one' }),
      // Flat FCM shape for the same notification, presented on Android.
      presentedPush('tray-3', { hostFingerprint: 'fp0123456789abcd', notificationId: 'agent:one' })
    )

    await dismissPresentedPushNotification('agent:one', 'fp0123456789abcd')

    expect(dismissed()).toEqual(['tray-1', 'tray-3'])
  })

  it('ignores notifications without a gateway identity', async () => {
    showInTray(presentedPush('tray-1', { hostId: 'host-1', notificationId: 'agent:one' }))

    await dismissPresentedPushNotification('agent:one', 'fp0123456789abcd')

    expect(Notifications.dismissNotificationAsync).not.toHaveBeenCalled()
  })

  it('reports tray query failures to the caller', async () => {
    vi.mocked(Notifications.getPresentedNotificationsAsync).mockRejectedValue(
      new Error('unavailable')
    )

    await expect(dismissPresentedPushNotification('agent:one', 'fp0123456789abcd')).rejects.toThrow(
      'unavailable'
    )
  })
})

it('a delayed dismissal preserves newer alerts, other epochs, and other hosts', async () => {
  const base = { hostFingerprint: 'host-a', notificationId: 'note', notificationEpoch: 'epoch-a' }
  showInTray(
    presentedPush('older', { ...base, notificationSeq: 1 }),
    presentedPush('equal', { ...base, notificationSeq: 2 }),
    presentedPush('newer', { ...base, notificationSeq: 3 }),
    presentedPush('restarted', { ...base, notificationSeq: 1, notificationEpoch: 'epoch-b' }),
    presentedPush('other-host', { ...base, notificationSeq: 1, hostFingerprint: 'host-b' }),
    presentedPush('legacy', base)
  )
  await dismissPresentedPushNotification('note', 'host-a', {
    notificationEpoch: 'epoch-a',
    notificationSeq: 2
  })
  expect(dismissed()).toEqual(['older', 'equal'])
})

it.each([undefined, {}, { notificationEpoch: 'epoch' }, { notificationSeq: 2 }])(
  'an incomplete dismissal fence %j removes only unversioned entries',
  async (fence) => {
    const base = { hostFingerprint: 'host-a', notificationId: 'note' }
    showInTray(
      presentedPush('unversioned', base),
      presentedPush('versioned', { ...base, notificationEpoch: 'epoch', notificationSeq: 2 }),
      presentedPush('epoch-only', { ...base, notificationEpoch: 'epoch' }),
      presentedPush('sequence-only', { ...base, notificationSeq: 2 })
    )
    await dismissPresentedPushNotification('note', 'host-a', fence)
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledExactlyOnceWith('unversioned')
  }
)

describe('dismissHostPushNotification', () => {
  const hostFingerprint = HOST_A.fingerprint

  beforeEach(() => {
    vi.mocked(loadHostCatalog).mockResolvedValue([
      { id: 'host-a', publicKeyB64: HOST_A.publicKeyB64 }
    ] as never)
  })

  it('a socket dismissal cannot clear another desktop or a newer notification', async () => {
    const event = {
      type: 'dismiss' as const,
      notificationId: 'same',
      notificationEpoch: 'epoch',
      notificationSeq: 2
    }
    const shown = (identifier: string, overrides: Record<string, unknown>) =>
      presentedPush(identifier, { hostFingerprint, ...event, ...overrides })
    showInTray(
      shown('older', { notificationSeq: 1 }),
      shown('newer', { notificationSeq: 3 }),
      shown('other', { hostFingerprint: 'other-host' }),
      shown('restarted', { notificationEpoch: 'new-epoch' })
    )
    await dismissHostPushNotification(event, 'host-a')
    expect(dismissed()).toEqual(['older'])
  })

  it('supports ID-only legacy dismissal while preserving host isolation', async () => {
    const base = { hostFingerprint, notificationId: 'same' }
    showInTray(
      presentedPush('versioned', { ...base, notificationEpoch: 'new', notificationSeq: 3 }),
      presentedPush('legacy', base),
      presentedPush('foreign', { ...base, hostFingerprint: 'other-host' })
    )
    await dismissHostPushNotification({ type: 'dismiss', notificationId: 'same' }, 'host-a')
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledExactlyOnceWith('legacy')
  })
})
