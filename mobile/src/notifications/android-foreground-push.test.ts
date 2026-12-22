import { beforeEach, expect, it, vi } from 'vitest'
import type { Notification, NotificationTrigger } from 'expo-notifications'
import { deferredPromise } from '../test-support/deferred-promise'
import { startAndroidForegroundPushPresentation } from './android-foreground-push'

const mocks = vi.hoisted(() => ({
  platform: { OS: 'android' },
  receive: (_notification: Notification) => {},
  remove: vi.fn(),
  eligible: vi.fn().mockResolvedValue(true),
  schedule: vi.fn().mockResolvedValue('message-1')
}))
vi.mock('./push-receive', () => ({ canPresentForegroundPush: mocks.eligible }))
vi.mock('react-native', () => ({ Platform: mocks.platform }))
vi.mock('expo-notifications', () => ({
  addNotificationReceivedListener: (listener: typeof mocks.receive) => {
    mocks.receive = listener
    return { remove: mocks.remove }
  },
  scheduleNotificationAsync: mocks.schedule
}))

function pushTrigger(remote: Record<string, unknown> | null): NotificationTrigger {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the presenter only reads whether the trigger carries a provider notification.
  return { type: 'push', remoteMessage: { notification: remote } } as unknown as NotificationTrigger
}

const QUIRKY_PUSH_DATA: Record<string, unknown> = {
  hostFingerprint: 'host',
  notificationId: 'event',
  notificationEpoch: 'epoch',
  notificationSeq: '3',
  paneKey: 'pane',
  channelId: 'quirky-desktop'
}

function notification(
  trigger: NotificationTrigger = pushTrigger(null),
  data: Record<string, unknown> = QUIRKY_PUSH_DATA
): Notification {
  return {
    date: 0,
    request: {
      identifier: 'message-1',
      trigger,
      content: {
        title: 'Test notification',
        subtitle: null,
        body: '',
        categoryIdentifier: null,
        sound: 'default',
        data
      }
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.eligible.mockReset().mockResolvedValue(true)
  mocks.platform.OS = 'android'
})

it('presents a title-only data push with its original identity, routing and channel', async () => {
  const stop = startAndroidForegroundPushPresentation()
  const incoming = notification()
  mocks.receive(incoming)
  await vi.waitFor(() => expect(mocks.schedule).toHaveBeenCalledOnce())
  expect(mocks.schedule).toHaveBeenCalledWith({
    identifier: incoming.request.identifier,
    content: {
      title: incoming.request.content.title,
      body: incoming.request.content.body,
      data: incoming.request.content.data,
      sound: 'default'
    },
    trigger: { channelId: 'quirky-desktop' }
  })
  stop()
  expect(mocks.remove).toHaveBeenCalledOnce()
})

it('does not reschedule its own local notification or normal provider notifications', () => {
  startAndroidForegroundPushPresentation()
  mocks.receive(notification(null))
  mocks.receive(notification({ channelId: 'quirky-desktop' }))
  mocks.receive(notification(pushTrigger({ title: 'Test' })))
  expect(mocks.schedule).not.toHaveBeenCalled()
})

it('leaves silent dismissals and unrelated messages alone', () => {
  startAndroidForegroundPushPresentation()
  mocks.receive(notification(undefined, { ...QUIRKY_PUSH_DATA, kind: 'dismiss' }))
  mocks.receive(notification(undefined, {}))
  expect(mocks.schedule).not.toHaveBeenCalled()
})

it('leaves iOS delivery unchanged', () => {
  mocks.platform.OS = 'ios'
  startAndroidForegroundPushPresentation()()
  expect(mocks.remove).not.toHaveBeenCalled()
})

it('waits for eligibility before scheduling, even if native presentation will bypass JS', async () => {
  const eligibility = deferredPromise<boolean>()
  mocks.eligible.mockReturnValue(eligibility.promise)
  startAndroidForegroundPushPresentation()
  mocks.receive(notification())
  expect(mocks.schedule).not.toHaveBeenCalled()
  // Model a dismissal arriving while the eligibility reads are in flight.
  eligibility.resolve(false)
  await Promise.resolve()
  expect(mocks.schedule).not.toHaveBeenCalled()
})

it('does not schedule when eligibility cannot be read', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mocks.eligible.mockRejectedValueOnce(new Error('storage unavailable'))
  startAndroidForegroundPushPresentation()
  mocks.receive(notification())
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce())
  expect(mocks.schedule).not.toHaveBeenCalled()
  warn.mockRestore()
})
