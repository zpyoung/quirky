import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AsyncStorage from '@react-native-async-storage/async-storage'
import NotificationsScreen from '../../app/notifications'
import MobileOnboardingScreen from '../../app/mobile-onboarding'
import { shouldPresentNotificationOptIn } from './notification-opt-in-gate'
import {
  attachPushRegistration,
  NOTIFICATIONS_REMOTE_PUSH_CAPABILITY,
  resetPushRegistrationForTests,
  setRemotePushEnabled,
  startPushTokenSync
} from './push-registration'
import { getDevicePushToken } from './push-token'
import { deviceStorage, IOS_TOKEN, pushHostClient } from './push-world.test-fixture'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcOk } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'

const mocks = vi.hoisted(() => ({ replace: vi.fn() }))
const permissions = vi.hoisted(() => () => ({
  ensureNotificationPermissions: async () => true,
  getNotificationPermissionState: async () => ({
    granted: true,
    status: 'granted',
    canAskAgain: true,
    authorizationReflectsUserChoice: true
  })
}))
vi.mock('@react-native-async-storage/async-storage', async () =>
  (await import('./push-world.test-fixture')).deviceStorageStub()
)
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Animated: { Value: class {}, View: 'View', multiply: () => 0 },
    Linking: { openSettings: vi.fn() }
  })
)
vi.mock('expo-router', () => ({
  useFocusEffect: vi.fn(),
  useLocalSearchParams: () => ({ hostId: 'host', steps: 'notifications' }),
  useRouter: () => ({ replace: mocks.replace })
}))
vi.mock('../components/QuirkyLogo', () => ({ QuirkyLogo: 'Logo' }))
vi.mock('../onboarding/MobileOnboardingPage', () => ({ MobileOnboardingPage: 'Page' }))
vi.mock('../transport/use-all-host-clients', () => ({ useAllHostClients: () => [] }))
vi.mock('../transport/host-store', () => ({ loadHostCatalog: async () => [] }))
vi.mock('./NotificationDeliverySection', () => ({ NotificationDeliverySection: 'Delivery' }))
vi.mock('./use-remote-push-capable-hosts', () => ({ useRemotePushCapableHosts: () => [] }))
vi.mock('./notification-permissions', permissions)
vi.mock('./mobile-notifications', permissions)
vi.mock('./desktop-notification-channel', () => ({
  ensureDesktopNotificationChannel: async () => {}
}))
vi.mock('./push-token', () => ({
  getDevicePushToken: vi.fn(),
  addPushTokenListener: () => () => {}
}))

let renderer: ReactTestRenderer | undefined
let stopSync: () => void
const records = () => JSON.parse(deviceStorage.get('quirky:remotePushHostRegistrations') ?? '{}')
const drain = () => vi.advanceTimersByTimeAsync(0)
async function connectedHost() {
  const client = pushHostClient([NOTIFICATIONS_REMOTE_PUSH_CAPABILITY])
  attachPushRegistration('host', client)
  await drain()
  client.sendRequest.mockClear()
  return client
}
// The onboarding pager renders once its viewport reports a width.
function layoutOnboarding() {
  renderer!.root
    .findAll((node) => node.props.onLayout !== undefined)[0]
    ?.props.onLayout({ nativeEvent: { layout: { width: 390 } } })
}
async function choose(entry: string) {
  await act(async () => {
    renderer = create(
      createElement(entry === 'settings' ? NotificationsScreen : MobileOnboardingScreen)
    )
  })
  await act(async () => layoutOnboarding())
  await act(async () => {
    if (entry === 'settings') {
      renderer!.root.findByType('Switch').props.onValueChange(true)
    } else {
      renderer!.root.findByType('Page').props.onNotificationChoice('enable')
    }
  })
}
function expectChoiceComplete(entry: string) {
  expect(deviceStorage.get('quirky:pushServiceNotificationsEnabled')).toBe('true')
  if (entry === 'settings') {
    expect(renderer!.root.findByType('Switch').props).toMatchObject({
      value: true,
      disabled: false
    })
  }
  if (entry === 'onboarding') {
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith('/h/host')
  }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  deviceStorage.clear()
  resetPushRegistrationForTests()
  vi.mocked(getDevicePushToken).mockResolvedValue(IOS_TOKEN)
  stopSync = startPushTokenSync()
})
afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  stopSync()
  resetPushRegistrationForTests()
  vi.useRealTimers()
})

it.each(['true', 'false'])(
  'requires consent before registering a legacy %s user',
  async (legacy) => {
    deviceStorage.set('quirky:pushNotificationsEnabled', legacy)
    const client = await connectedHost()
    await expect(shouldPresentNotificationOptIn()).resolves.toBe(true)
    await drain()
    expect(getDevicePushToken).not.toHaveBeenCalled()
    expect(client.sendRequest).not.toHaveBeenCalled()
    await choose('onboarding')
    await drain()
    await expect(shouldPresentNotificationOptIn()).resolves.toBe(false)
    expect(client.methods()).toEqual(['notifications.registerPush'])
  }
)

it('remembers Not now without registering and does not ask again', async () => {
  deviceStorage.set('quirky:pushNotificationsEnabled', 'true')
  const client = await connectedHost()
  await act(async () => {
    renderer = create(createElement(MobileOnboardingScreen))
  })
  await act(async () => layoutOnboarding())
  await act(async () => {
    renderer!.root.findByType('Page').props.onNotificationChoice('skip')
  })
  await drain()
  await expect(shouldPresentNotificationOptIn()).resolves.toBe(false)
  expect(deviceStorage.get('quirky:pushServiceNotificationsEnabled')).toBe('false')
  expect(getDevicePushToken).not.toHaveBeenCalled()
  expect(client.methods()).not.toContain('notifications.registerPush')
})

const ENTRIES = ['settings', 'onboarding']

it.each(ENTRIES)('%s schedules exactly one registration with token sync running', async (entry) => {
  const client = await connectedHost()
  await choose(entry)
  await drain()
  expectChoiceComplete(entry)
  expect(client.methods()).toEqual(['notifications.registerPush'])
  expect(records().registeredHostIds).toEqual(['host'])
})

it.each(ENTRIES)(
  '%s finishes local consent while native token acquisition is pending',
  async (entry) => {
    const client = await connectedHost()
    const pending = deferredPromise<typeof IOS_TOKEN>()
    vi.mocked(getDevicePushToken).mockReturnValue(pending.promise)
    await choose(entry)
    await drain()
    expectChoiceComplete(entry)
    expect(getDevicePushToken).toHaveBeenCalledOnce()
    expect(client.sendRequest).not.toHaveBeenCalled()
    pending.resolve(IOS_TOKEN)
    await drain()
    expect(client.methods()).toEqual(['notifications.registerPush'])
  }
)

it.each(ENTRIES)('%s finishes local consent while registration RPC is pending', async (entry) => {
  const client = await connectedHost()
  const pending = deferredPromise<RpcResponse>()
  client.sendRequest.mockImplementationOnce(() => pending.promise)
  await choose(entry)
  await drain()
  expectChoiceComplete(entry)
  expect(client.sendRequest).toHaveBeenCalledOnce()
  expect(records().registeredHostIds).toEqual([])
  pending.resolve(rpcOk({ registered: true }))
  await drain()
  expect(records().registeredHostIds).toEqual(['host'])
  expect(client.sendRequest).toHaveBeenCalledOnce()
})

it('waits for durable local records and schedules one unregister without waiting for its RPC', async () => {
  const client = await connectedHost()
  await setRemotePushEnabled(true)
  await drain()
  client.sendRequest.mockClear()
  const write = deferredPromise<void>()
  vi.mocked(AsyncStorage.setItem)
    .mockImplementationOnce(async (key, value) => {
      deviceStorage.set(key, value)
    })
    .mockImplementationOnce(async (key, value) => {
      await write.promise
      deviceStorage.set(key, value)
    })
  const rpc = deferredPromise<RpcResponse>()
  client.sendRequest.mockImplementationOnce(() => rpc.promise)
  const completed = vi.fn()
  const disable = setRemotePushEnabled(false).then(completed)
  await drain()
  expect(completed).not.toHaveBeenCalled()
  expect(client.sendRequest).not.toHaveBeenCalled()
  write.resolve()
  await disable
  await drain()
  expect(completed).toHaveBeenCalledOnce()
  expect(records().pendingUnregisterHostIds).toEqual(['host'])
  expect(client.methods()).toEqual(['notifications.unregisterPush'])
  rpc.resolve(rpcOk(undefined))
  await drain()
  expect(records()).toEqual({ registeredHostIds: [], pendingUnregisterHostIds: [] })
  expect(client.sendRequest).toHaveBeenCalledOnce()
})

it('exposes a failed consent write without scheduling or changing durable consent', async () => {
  const client = await connectedHost()
  vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('consent write failed'))
  await expect(setRemotePushEnabled(true)).rejects.toThrow('consent write failed')
  await drain()
  expect(deviceStorage.has('quirky:pushServiceNotificationsEnabled')).toBe(false)
  expect(client.sendRequest).not.toHaveBeenCalled()
})

it('exposes a failed records write and still schedules exactly one cleanup', async () => {
  const client = await connectedHost()
  await setRemotePushEnabled(true)
  await drain()
  client.sendRequest.mockClear()
  vi.mocked(AsyncStorage.setItem)
    .mockImplementationOnce(async (key, value) => {
      deviceStorage.set(key, value)
    })
    .mockRejectedValueOnce(new Error('records write failed'))
  await expect(setRemotePushEnabled(false)).rejects.toThrow('records write failed')
  await drain()
  expect(deviceStorage.get('quirky:pushServiceNotificationsEnabled')).toBe('false')
  expect(client.methods()).toEqual(['notifications.unregisterPush'])
  expect(records()).toEqual({ registeredHostIds: [], pendingUnregisterHostIds: [] })
})
