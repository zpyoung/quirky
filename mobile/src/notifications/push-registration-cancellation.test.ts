import { AppState } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcOk } from '../test-support/rpc-test-client'
import { removeHost } from '../transport/host-store'
import { removeHostAndCloseClient } from '../transport/host-removal-lifecycle'
import type { RpcResponse } from '../transport/types'
import { ensureDesktopNotificationChannel } from './desktop-notification-channel'
import { DEFAULT_NOTIFICATION_DELIVERY } from './notification-delivery-preferences'
import {
  attachPushRegistration,
  resetPushRegistrationForTests,
  setNotificationDeliveryPreferences,
  setRemotePushEnabled,
  startPushTokenSync,
  unregisterPushForRemovedHost,
  NOTIFICATIONS_REMOTE_PUSH_CAPABILITY
} from './push-registration'
import { addPushTokenListener, getDevicePushToken, type MobilePushToken } from './push-token'
import { deviceStorage, IOS_TOKEN, pushHostClient } from './push-world.test-fixture'

vi.mock('./desktop-notification-channel', () => ({
  ensureDesktopNotificationChannel: vi.fn(async () => {})
}))
vi.mock('../transport/host-store', () => ({ removeHost: vi.fn() }))
vi.mock('../device-store/device-store', () => ({ wipeHostStore: async () => undefined }))
vi.mock('../mobile-web-shell/removed-host-shell-cache', () => ({
  forgetHostUpdateFailures: async () => undefined,
  deleteHostPageCache: async () => undefined
}))
vi.mock('./mobile-push-lease-renewal', () => ({ startMobilePushLeaseRenewal: () => () => {} }))
vi.mock('@react-native-async-storage/async-storage', async () =>
  (await import('./push-world.test-fixture')).deviceStorageStub()
)
vi.mock('./push-token', () => ({ getDevicePushToken: vi.fn(), addPushTokenListener: vi.fn() }))

const records = () => JSON.parse(deviceStorage.get('quirky:remotePushHostRegistrations') ?? '{}')
const registered = () => rpcOk({ registered: true })
const settleTimers = () => new Promise((resolve) => setTimeout(resolve, 10))

function connect(register: () => RpcResponse | Promise<RpcResponse> = registered) {
  const connection = pushHostClient([NOTIFICATIONS_REMOTE_PUSH_CAPABILITY], {
    'notifications.registerPush': register
  })
  const detach = attachPushRegistration('host', connection)
  return { connection, detach }
}

beforeEach(() => {
  vi.clearAllMocks()
  AppState.currentState = 'active'
  resetPushRegistrationForTests()
  deviceStorage.clear()
  deviceStorage.set('quirky:pushServiceNotificationsEnabled', 'true')
  vi.mocked(getDevicePushToken).mockResolvedValue(IOS_TOKEN)
  vi.mocked(addPushTokenListener).mockReturnValue(() => {})
  vi.mocked(removeHost).mockReset()
})

afterEach(() => vi.useRealTimers())

it('does not resurrect a removed host when its registration response arrives late', async () => {
  const pending = deferredPromise<RpcResponse>()
  const { connection } = connect(() => pending.promise)
  await vi.waitFor(() =>
    expect(connection.sendRequest).toHaveBeenCalledWith(
      'notifications.registerPush',
      expect.anything(),
      expect.anything()
    )
  )
  const removal = unregisterPushForRemovedHost('host')
  expect(connection.methods()).not.toContain('notifications.unregisterPush')
  pending.resolve(registered())
  await removal
  await settleTimers()
  expect(records().registeredHostIds).toEqual([])
  expect(records().pendingUnregisterHostIds).toEqual([])
})

it('does not start registration after removal while native token lookup was pending', async () => {
  const pending = deferredPromise<MobilePushToken | null>()
  vi.mocked(getDevicePushToken).mockReturnValueOnce(pending.promise)
  const { connection } = connect()
  await vi.waitFor(() => expect(getDevicePushToken).toHaveBeenCalled())
  await unregisterPushForRemovedHost('host')
  pending.resolve(IOS_TOKEN)
  await settleTimers()
  expect(connection.methods()).not.toContain('notifications.registerPush')
})

it('does not register with stale consent after the user disables notifications during token lookup', async () => {
  const pending = deferredPromise<MobilePushToken | null>()
  vi.mocked(getDevicePushToken).mockReturnValueOnce(pending.promise)
  const { connection } = connect()
  await vi.waitFor(() => expect(getDevicePushToken).toHaveBeenCalled())
  const disabled = setRemotePushEnabled(false)
  pending.resolve(IOS_TOKEN)
  await disabled
  await vi.waitFor(() => expect(connection.methods()).toContain('notifications.unregisterPush'))
  expect(connection.methods()).not.toContain('notifications.registerPush')
})

it('waits for the Android notification channel before registering a token', async () => {
  const pending = deferredPromise<void>()
  vi.mocked(ensureDesktopNotificationChannel).mockReturnValueOnce(pending.promise)
  const { connection } = connect()
  await vi.waitFor(() => expect(ensureDesktopNotificationChannel).toHaveBeenCalled())
  expect(getDevicePushToken).not.toHaveBeenCalled()
  expect(connection.methods()).not.toContain('notifications.registerPush')
  pending.resolve()
  await vi.waitFor(() => expect(connection.methods()).toContain('notifications.registerPush'))
})

it('completes disable while native token acquisition remains unresolved, and rejects late tokens', async () => {
  vi.useFakeTimers()
  deviceStorage.set(
    'quirky:remotePushHostRegistrations',
    JSON.stringify({
      registeredHostIds: ['host'],
      pendingUnregisterHostIds: []
    })
  )
  const pending = deferredPromise<MobilePushToken | null>()
  vi.mocked(getDevicePushToken).mockReturnValueOnce(pending.promise)
  const stop = startPushTokenSync()
  const { connection } = connect()
  await vi.advanceTimersByTimeAsync(0)
  expect(getDevicePushToken).toHaveBeenCalledOnce()
  await setRemotePushEnabled(false)
  expect(records().pendingUnregisterHostIds).toEqual(['host'])
  expect(connection.methods()).not.toContain('notifications.unregisterPush')
  await vi.advanceTimersByTimeAsync(2_000)
  expect(deviceStorage.get('quirky:pushServiceNotificationsEnabled')).toBe('false')
  expect(records()).toEqual({ registeredHostIds: [], pendingUnregisterHostIds: [] })
  expect(connection.methods()).toContain('notifications.unregisterPush')
  pending.resolve(IOS_TOKEN)
  vi.mocked(addPushTokenListener).mock.calls[0]![0](IOS_TOKEN)
  await vi.advanceTimersByTimeAsync(0)
  expect(connection.methods()).not.toContain('notifications.registerPush')
  stop()
})

it('restores registration without reconnect after metadata removal fails, retaining detach ownership', async () => {
  const { connection, detach } = connect()
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  vi.mocked(removeHost).mockRejectedValueOnce(new Error('metadata failure'))
  const close = vi.fn()
  await expect(removeHostAndCloseClient('host', close)).rejects.toThrow('metadata failure')
  expect(close).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  expect(connection.methods()).toEqual([
    'status.get',
    'notifications.registerPush',
    'notifications.unregisterPush',
    'status.get',
    'notifications.registerPush'
  ])
  detach()
  connection.sendRequest.mockClear()
  await setRemotePushEnabled(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(connection.sendRequest).not.toHaveBeenCalled()
})

it('does not revive a connection detached while metadata removal was pending', async () => {
  const { connection, detach } = connect()
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  const commit = deferredPromise<void>()
  vi.mocked(removeHost).mockImplementationOnce(async () => {
    await commit.promise
    throw new Error('metadata failure')
  })
  const removal = expect(removeHostAndCloseClient('host', vi.fn())).rejects.toThrow(
    'metadata failure'
  )
  await vi.waitFor(() => expect(removeHost).toHaveBeenCalled())
  detach()
  connection.sendRequest.mockClear()
  commit.resolve()
  await removal
  await setRemotePushEnabled(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(connection.sendRequest).not.toHaveBeenCalled()
})

it('retires late registration ownership before a failed removal restores a fresh registration', async () => {
  const oldRegister = deferredPromise<RpcResponse>()
  const newRegister = deferredPromise<RpcResponse>()
  const register = vi
    .fn<() => Promise<RpcResponse>>()
    .mockReturnValueOnce(oldRegister.promise)
    .mockReturnValue(newRegister.promise)
  const { connection } = connect(register)
  await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
  vi.mocked(removeHost).mockRejectedValueOnce(new Error('metadata failure'))
  const removal = expect(removeHostAndCloseClient('host', vi.fn())).rejects.toThrow(
    'metadata failure'
  )
  expect(connection.methods()).not.toContain('notifications.unregisterPush')
  oldRegister.resolve(registered())
  await removal
  await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(2))
  expect(records().registeredHostIds).toEqual([])
  newRegister.resolve(registered())
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
})

it('still commits removal when unregister and cleanup storage fail', async () => {
  const { connection } = connect()
  await vi.waitFor(() => expect(records().registeredHostIds).toEqual(['host']))
  connection.sendRequest.mockRejectedValueOnce(new Error('socket closed'))
  vi.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk full'))
  const close = vi.fn()
  await removeHostAndCloseClient('host', close)
  expect(removeHost).toHaveBeenCalledWith('host')
  expect(close).toHaveBeenCalledWith('host')
})

it('replaces an in-flight registration with the latest away and sound preferences', async () => {
  const first = deferredPromise<RpcResponse>()
  const register = vi
    .fn<() => RpcResponse | Promise<RpcResponse>>(registered)
    .mockReturnValueOnce(first.promise)
  const { connection, detach } = connect(register)
  await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
  const update = setNotificationDeliveryPreferences({
    ...DEFAULT_NOTIFICATION_DELIVERY,
    onlyWhenDesktopAway: false,
    sound: false
  })
  first.resolve(registered())
  await update
  await vi.waitFor(() => expect(register.mock.calls.length).toBeGreaterThan(1))
  expect(connection.paramsOf('notifications.registerPush').at(-1)).toMatchObject({
    filter: { onlyWhenDesktopAway: false, sound: false }
  })
  expect(connection.methods()).toContain('notifications.unregisterPush')
  detach()
})
