vi.mock('./desktop-notification-channel', () => ({
  ensureDesktopNotificationChannel: vi.fn(async () => {})
}))
import { AppState } from 'react-native'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcOk } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import {
  loadPushNotificationsEnabled,
  loadRemotePushHostRegistrations,
  savePushNotificationsEnabled,
  saveRemotePushHostRegistrations,
  type RemotePushHostRegistrations
} from '../storage/preferences'
import { addPushTokenListener, getDevicePushToken, type MobilePushToken } from './push-token'
import {
  NOTIFICATIONS_REMOTE_PUSH_CAPABILITY,
  attachPushRegistration,
  resetPushRegistrationForTests,
  setRemotePushEnabled,
  startPushTokenSync,
  unregisterPushForRemovedHost
} from './push-registration'
import { IOS_TOKEN, pushHostClient } from './push-world.test-fixture'

vi.mock('../storage/preferences', () => ({
  loadPushNotificationsEnabled: vi.fn(),
  savePushNotificationsEnabled: vi.fn(),
  loadRemotePushHostRegistrations: vi.fn(),
  saveRemotePushHostRegistrations: vi.fn()
}))

vi.mock('./push-token', () => ({
  getDevicePushToken: vi.fn(),
  addPushTokenListener: vi.fn()
}))

// Every await in the module resolves immediately, so one macrotask drains the reconcile chain.
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

const CAPABLE = [NOTIFICATIONS_REMOTE_PUSH_CAPABILITY]

/** Turns the switch on and connects one host, as a settled app would be. */
async function connectEnabled(client = pushHostClient(CAPABLE), hostId = 'host-1') {
  await setRemotePushEnabled(true)
  const detach = attachPushRegistration(hostId, client)
  await flush()
  return { client, detach }
}

function relaunchAndConnect(client = pushHostClient(CAPABLE)) {
  resetPushRegistrationForTests()
  attachPushRegistration('host-1', client)
  return client
}

let enabled = false
let stored: RemotePushHostRegistrations

beforeEach(() => {
  vi.clearAllMocks()
  AppState.currentState = 'active'
  resetPushRegistrationForTests()
  enabled = false
  stored = { registeredHostIds: [], pendingUnregisterHostIds: [] }

  vi.mocked(loadPushNotificationsEnabled).mockImplementation(async () => enabled)
  vi.mocked(savePushNotificationsEnabled).mockImplementation(async (value) => {
    enabled = value
  })
  vi.mocked(loadRemotePushHostRegistrations).mockImplementation(async () => stored)
  vi.mocked(saveRemotePushHostRegistrations).mockImplementation(async (value) => {
    stored = value
  })
  vi.mocked(getDevicePushToken).mockResolvedValue(IOS_TOKEN)
})

const NO_RECORDS = { registeredHostIds: [], pendingUnregisterHostIds: [] }
const PENDING_UNREGISTER = {
  registeredHostIds: ['host-1'],
  pendingUnregisterHostIds: ['host-1']
}
const timedOut = () => Promise.reject(new Error('request timed out'))

describe('push registration capability gating', () => {
  it('registers a connected host that advertises remote push', async () => {
    const { client } = await connectEnabled()

    expect(client.paramsOf('notifications.registerPush')[0]).toEqual({
      platform: 'ios',
      token: IOS_TOKEN.token,
      apnsEnvironment: 'sandbox',
      filter: { onlyWhenDesktopAway: true, sound: true }
    })
    expect(stored.registeredHostIds).toEqual(['host-1'])
  })

  it('never calls registerPush on a host without the capability', async () => {
    const { client } = await connectEnabled(pushHostClient(['some-other.v1']), 'host-legacy')

    expect(client.methods()).toEqual(['status.get'])
    expect(stored.registeredHostIds).toEqual([])
  })

  it('reconciles disabled consent even without registration records', async () => {
    const client = pushHostClient(CAPABLE)
    attachPushRegistration('host-1', client)
    await flush()

    expect(client.methods()).toEqual(['status.get', 'notifications.unregisterPush'])
  })

  it('omits apnsEnvironment for an Android token', async () => {
    vi.mocked(getDevicePushToken).mockResolvedValue({ platform: 'android', token: 'fcm-token' })
    const { client } = await connectEnabled()

    const [params] = client.paramsOf('notifications.registerPush')
    expect(params).toMatchObject({ platform: 'android', token: 'fcm-token' })
    expect(params).not.toHaveProperty('apnsEnvironment')
  })

  it('registers nothing when the device has no push token at all', async () => {
    vi.mocked(getDevicePushToken).mockResolvedValue(null)
    const { client } = await connectEnabled(pushHostClient(CAPABLE), 'host-simulator')

    expect(client.methods()).toEqual(['status.get'])
  })

  it('asks only once when the host answers that it has no push capability', async () => {
    const { client } = await connectEnabled(pushHostClient(['some-other.v1']), 'host-legacy')

    await setRemotePushEnabled(true)
    await flush()

    expect(client.methods()).toEqual(['status.get'])
  })

  it('re-probes a host whose first status.get never answered', async () => {
    vi.useFakeTimers()
    let probeFails = true
    const client = pushHostClient(CAPABLE, {
      'status.get': () => (probeFails ? timedOut() : rpcOk({ capabilities: CAPABLE }))
    })
    await setRemotePushEnabled(true)
    attachPushRegistration('host-1', client)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.methods()).toEqual(['status.get'])

    // A failed probe retries while the same connection remains active.
    probeFails = false
    await vi.advanceTimersByTimeAsync(1_000)
    await Promise.resolve()
    await Promise.resolve()

    expect(client.methods()).toEqual(['status.get', 'status.get', 'notifications.registerPush'])
    vi.useRealTimers()
  })

  it('retries the device token on the next reconcile after the device had none', async () => {
    vi.mocked(getDevicePushToken).mockResolvedValueOnce(null).mockResolvedValue(IOS_TOKEN)
    const { client } = await connectEnabled()
    expect(client.methods()).toEqual(['status.get'])

    // A token can be missing only for now: APNs registration still in flight.
    await setRemotePushEnabled(true)
    await flush()

    expect(client.methods()).toContain('notifications.registerPush')
  })
})

describe('push registration token changes', () => {
  it('re-registers every connected host when the provider rolls the token', async () => {
    let onTokenChange: ((token: MobilePushToken) => void) | null = null
    vi.mocked(addPushTokenListener).mockImplementation((listener) => {
      onTokenChange = listener
      return () => {}
    })
    const { client } = await connectEnabled()
    const stop = startPushTokenSync()

    onTokenChange?.({ platform: 'ios', token: 'b'.repeat(64), apnsEnvironment: 'production' })
    await flush()

    const registers = client.paramsOf('notifications.registerPush')
    expect(registers).toHaveLength(2)
    expect(registers[1]).toMatchObject({ token: 'b'.repeat(64), apnsEnvironment: 'production' })
    stop()
  })
})

describe('push unregistration', () => {
  it('unregisters a connected host as soon as the switch goes off', async () => {
    const { client } = await connectEnabled()

    await setRemotePushEnabled(false)
    await flush()

    expect(client.methods()).toContain('notifications.unregisterPush')
    expect(stored).toMatchObject(NO_RECORDS)
  })

  it('retries the unregister on a host that was offline when the switch went off', async () => {
    const { client, detach } = await connectEnabled()
    detach()

    await setRemotePushEnabled(false)
    await flush()
    expect(client.methods()).not.toContain('notifications.unregisterPush')
    expect(stored.pendingUnregisterHostIds).toEqual(['host-1'])

    // A fresh process: only the persisted intent survives the restart.
    const reconnected = relaunchAndConnect()
    await flush()

    // No probe first: a pending switch-off must not wait on a status.get that may never answer.
    expect(reconnected.methods()).toEqual(['notifications.unregisterPush'])
    expect(stored.pendingUnregisterHostIds).toEqual([])
  })

  it('recovers an offline disable after its cleanup write fails and mobile restarts', async () => {
    const { detach } = await connectEnabled()
    detach()
    vi.mocked(saveRemotePushHostRegistrations).mockRejectedValueOnce(new Error('disk full'))

    await expect(setRemotePushEnabled(false)).rejects.toThrow('disk full')
    expect(enabled).toBe(false)
    expect(stored.pendingUnregisterHostIds).toEqual([])

    const reconnected = relaunchAndConnect()
    await flush()

    expect(reconnected.methods()).toEqual(['status.get', 'notifications.unregisterPush'])
    expect(stored).toEqual(NO_RECORDS)
  })

  it('keeps the pending intent when the retry itself fails', async () => {
    stored = PENDING_UNREGISTER
    const closed = () => Promise.reject(new Error('socket closed'))

    attachPushRegistration(
      'host-1',
      pushHostClient(CAPABLE, { 'notifications.unregisterPush': closed })
    )
    await flush()

    expect(stored.pendingUnregisterHostIds).toEqual(['host-1'])
  })

  it('unregisters best-effort before a removed host loses its credentials', async () => {
    const { client } = await connectEnabled()

    await unregisterPushForRemovedHost('host-1')

    expect(client.methods()).toContain('notifications.unregisterPush')
    expect(stored).toMatchObject(NO_RECORDS)
  })

  it('drops a removed host that was never connected without any request', async () => {
    stored = { registeredHostIds: ['host-gone'], pendingUnregisterHostIds: ['host-gone'] }

    await unregisterPushForRemovedHost('host-gone')

    expect(stored).toEqual(NO_RECORDS)
  })

  it('unregisters a pending host even when its capability probe never answers', async () => {
    stored = PENDING_UNREGISTER
    const client = pushHostClient(CAPABLE, { 'status.get': timedOut })

    attachPushRegistration('host-1', client)
    await flush()

    // Gating this on the probe leaves the gateway pushing while the switch reads off.
    expect(client.methods()).toEqual(['notifications.unregisterPush'])
    expect(stored.pendingUnregisterHostIds).toEqual([])
  })

  it('re-arms the unregister when the switch goes off while a register is in flight', async () => {
    const register = deferredPromise<RpcResponse>()
    const { client } = await connectEnabled(
      pushHostClient(CAPABLE, { 'notifications.registerPush': () => register.promise })
    )

    // The sweep snapshots `registered` while this host is still only in flight.
    const switchedOff = setRemotePushEnabled(false)
    await flush()
    register.resolve(rpcOk({ registered: true, registrationId: 'registration-1' }))
    await switchedOff
    await flush()

    // Recording the late success would leave a live registration behind a switch that reads off.
    expect(client.methods()).toContain('notifications.unregisterPush')
    expect(stored).toEqual(NO_RECORDS)
  })
})

it('does not register or renew when a connected phone is in the background', async () => {
  AppState.currentState = 'background'
  const { client } = await connectEnabled(pushHostClient(CAPABLE), 'background-phone')
  expect(client.methods()).not.toContain('notifications.registerPush')
  AppState.currentState = 'active'
  attachPushRegistration('background-phone', client)
  await flush()
  expect(client.methods()).toContain('notifications.registerPush')
})
