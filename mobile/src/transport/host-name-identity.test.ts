import { beforeEach, describe, expect, it, vi } from 'vitest'

const asyncStorageMock = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn()
}))

const secureStoreMock = vi.hoisted(() => ({
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn()
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: asyncStorageMock
}))

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  ...secureStoreMock
}))

vi.mock('./host-credential-cleanup', () => ({
  cancelPendingHostCredentialCleanup: vi.fn().mockResolvedValue(undefined),
  recordHostCredentialCleanupIntent: vi.fn().mockResolvedValue(undefined),
  scheduleHostCredentialCleanup: vi.fn().mockResolvedValue(undefined),
  retryPendingHostCredentialCleanups: vi.fn()
}))

import {
  loadHosts,
  resetHostStoreForTests,
  savePairedHost,
  updateHostDescriptor,
  updateHostNameAndEndpoint
} from './host-store'
import { StoredHostProfileSchema, type StoredHostProfile } from './types'

const HOSTS_STORAGE_KEY = 'quirky:hosts'

const GENERATED_HOST = {
  id: 'host-1',
  name: 'Host 1',
  endpoint: 'ws://127.0.0.1:1',
  publicKeyB64: 'key-1',
  lastConnected: 0
}

const TYPED_HOST = {
  id: 'host-2',
  name: 'Windows-Low Spec',
  endpoint: 'ws://127.0.0.1:2',
  publicKeyB64: 'key-2',
  lastConnected: 0
}

describe('host name identity', () => {
  let storedHostsRaw: string

  beforeEach(() => {
    vi.clearAllMocks()
    resetHostStoreForTests()
    storedHostsRaw = JSON.stringify([GENERATED_HOST, TYPED_HOST])
    asyncStorageMock.getItem.mockImplementation(async (key: string) =>
      key === HOSTS_STORAGE_KEY ? storedHostsRaw : null
    )
    asyncStorageMock.setItem.mockImplementation(async (key: string, raw: string) => {
      if (key === HOSTS_STORAGE_KEY) {
        storedHostsRaw = raw
      }
    })
    secureStoreMock.setItemAsync.mockResolvedValue(undefined)
    secureStoreMock.getItemAsync.mockResolvedValue('device-token')
  })

  function stored(): StoredHostProfile[] {
    return StoredHostProfileSchema.array().parse(JSON.parse(storedHostsRaw))
  }

  function storedRecord(hostId: string): StoredHostProfile | undefined {
    return stored().find(({ id }) => id === hostId)
  }

  function report(hostId: string, machineName: string | null = 'm4airs-Air'): Promise<void> {
    return updateHostDescriptor(hostId, { machineName, platform: 'darwin' })
  }

  function rePair(host: StoredHostProfile, changes: Partial<StoredHostProfile> = {}) {
    return savePairedHost({ ...host, deviceToken: 'fresh-token', lastConnected: 99, ...changes })
  }

  describe('legacy classification', () => {
    it('treats a typed legacy name as a phone override and a generated one as none', async () => {
      const hosts = await loadHosts()
      expect(hosts.find(({ id }) => id === GENERATED_HOST.id)?.personalName).toBeUndefined()
      expect(hosts.find(({ id }) => id === TYPED_HOST.id)?.personalName).toBe('Windows-Low Spec')
    })

    it('does not re-classify an adopted machine name once identity fields exist', async () => {
      // A record the descriptor writer already touched: non-generated name, no override.
      storedHostsRaw = JSON.stringify([
        {
          ...GENERATED_HOST,
          name: 'm4airs-Air',
          lastKnownMachineName: 'm4airs-Air',
          lastKnownHostPlatform: 'darwin'
        }
      ])
      const hosts = await loadHosts()
      expect(hosts[0]?.personalName).toBeUndefined()
    })

    it('drops only an identity value this build cannot read, never the paired host', async () => {
      // A newer build's platform, or an empty string, as a rolled-back app would find them.
      storedHostsRaw = JSON.stringify([
        { ...GENERATED_HOST, lastKnownHostPlatform: 'plan9', lastKnownMachineName: 'Studio' },
        { ...TYPED_HOST, personalName: '', lastKnownMachineName: '' }
      ])
      const loaded = await loadHosts()
      expect(loaded.map(({ id }) => id)).toEqual([GENERATED_HOST.id, TYPED_HOST.id])
      expect(loaded[0]?.lastKnownHostPlatform).toBeUndefined()
      expect(loaded[0]?.lastKnownMachineName).toBe('Studio')
      // The next write persists the list it parsed, so a dropped record would be gone for good.
      await updateHostNameAndEndpoint(TYPED_HOST.id, { endpoint: 'ws://10.0.0.9:6768' })
      const records: Record<string, unknown>[] = JSON.parse(storedHostsRaw)
      expect(records.map(({ id }) => id)).toEqual([GENERATED_HOST.id, TYPED_HOST.id])
      expect(records[0]).not.toHaveProperty('lastKnownHostPlatform')
      expect(records[1]).not.toHaveProperty('lastKnownMachineName')
      expect(records[1]?.personalName).toBe('Windows-Low Spec')
    })
  })

  describe('updateHostDescriptor', () => {
    it('adopts a reported machine name as the display name of an unoverridden host', async () => {
      await report(GENERATED_HOST.id)
      expect(storedRecord(GENERATED_HOST.id)).toMatchObject({
        name: 'm4airs-Air',
        lastKnownMachineName: 'm4airs-Air',
        lastKnownHostPlatform: 'darwin'
      })
    })

    it('records the descriptor under an override without touching the display name', async () => {
      await report(TYPED_HOST.id)
      expect(storedRecord(TYPED_HOST.id)).toMatchObject({
        name: 'Windows-Low Spec',
        personalName: 'Windows-Low Spec',
        lastKnownMachineName: 'm4airs-Air'
      })
    })

    it('writes nothing for a desktop that reports neither field', async () => {
      await updateHostDescriptor(GENERATED_HOST.id, { machineName: null, platform: null })
      expect(asyncStorageMock.setItem).not.toHaveBeenCalled()
      expect(storedRecord(GENERATED_HOST.id)?.name).toBe('Host 1')
    })

    it('clears a stale machine name when a live host stops reporting one', async () => {
      await report(GENERATED_HOST.id)
      await report(GENERATED_HOST.id, null)
      const record = storedRecord(GENERATED_HOST.id)
      expect(record?.lastKnownMachineName).toBeUndefined()
      // The display name is kept: there is nothing better to fall back to.
      expect(record?.name).toBe('m4airs-Air')
    })

    it('swallows unreadable storage instead of surfacing an error', async () => {
      storedHostsRaw = '{'
      await expect(
        updateHostDescriptor(GENERATED_HOST.id, { machineName: 'm4airs-Air', platform: 'darwin' })
      ).resolves.toBeUndefined()
    })
  })

  describe('re-pair', () => {
    it('preserves the override and descriptor a pairing save knows nothing about', async () => {
      await report(TYPED_HOST.id)
      await rePair(TYPED_HOST, { endpoint: 'ws://10.0.0.9:6768' })
      expect(storedRecord(TYPED_HOST.id)).toMatchObject({
        name: 'Windows-Low Spec',
        personalName: 'Windows-Low Spec',
        lastKnownMachineName: 'm4airs-Air',
        lastKnownHostPlatform: 'darwin',
        endpoint: 'ws://10.0.0.9:6768'
      })
    })

    it('re-resolves an adopted name after a re-pair that offered the stored one', async () => {
      await report(GENERATED_HOST.id)
      await rePair(GENERATED_HOST)
      expect(storedRecord(GENERATED_HOST.id)?.name).toBe('m4airs-Air')
    })

    it('does not roll back identity changed since a connection took its profile snapshot', async () => {
      await report(TYPED_HOST.id, 'Studio')
      // A connection holds this for its lifetime; a save built from it must not roll identity back.
      const snapshot = (await loadHosts()).find(({ id }) => id === TYPED_HOST.id)!
      await updateHostNameAndEndpoint(TYPED_HOST.id, { personalName: null })
      await report(TYPED_HOST.id, 'Studio 2')
      await savePairedHost({ ...snapshot, lastConnected: 99 })
      const record = storedRecord(TYPED_HOST.id)
      expect(record?.personalName).toBeUndefined()
      expect(record).toMatchObject({
        name: 'Studio 2',
        lastKnownMachineName: 'Studio 2',
        lastConnected: 99
      })
    })
  })

  describe('phone override edit', () => {
    it('sets the override and the display name together', async () => {
      await updateHostNameAndEndpoint(GENERATED_HOST.id, { personalName: 'Basement Rig' })
      expect(storedRecord(GENERATED_HOST.id)).toMatchObject({
        name: 'Basement Rig',
        personalName: 'Basement Rig'
      })
    })

    it('clearing the override returns to the desktop-reported name', async () => {
      await report(TYPED_HOST.id)
      await updateHostNameAndEndpoint(TYPED_HOST.id, { personalName: null })
      const record = storedRecord(TYPED_HOST.id)
      expect(record?.personalName).toBeUndefined()
      expect(record?.name).toBe('m4airs-Air')
    })

    it('clearing with no known machine name regenerates a Host N name', async () => {
      await updateHostNameAndEndpoint(TYPED_HOST.id, { personalName: null })
      const record = storedRecord(TYPED_HOST.id)
      expect(record?.personalName).toBeUndefined()
      // "Host 2" is taken by nothing here but "Host 1" exists, so the counter lands on 2.
      expect(record?.name).toBe('Host 2')
    })

    it('keeps an already-generated name when clearing a no-op override', async () => {
      await updateHostNameAndEndpoint(GENERATED_HOST.id, { personalName: null })
      expect(storedRecord(GENERATED_HOST.id)?.name).toBe('Host 1')
    })
  })
})

describe('updateHostNameAndEndpoint', () => {
  beforeEach(() => {
    resetHostStoreForTests()
    asyncStorageMock.getItem.mockReset()
    asyncStorageMock.setItem.mockReset()
  })

  const stored = [
    {
      id: 'host-1',
      name: 'Desk',
      endpoint: 'ws://100.64.0.5:6768',
      publicKeyB64: 'pk',
      lastConnected: 1
    },
    {
      id: 'host-2',
      name: 'Laptop',
      endpoint: 'wss://laptop.example:8443',
      publicKeyB64: 'pk-2',
      lastConnected: 2
    }
  ]

  // Legacy typed names parse as phone overrides, so the untouched row keeps its override too.
  const legacyOverride = (host: (typeof stored)[number]) => ({ ...host, personalName: host.name })

  function writtenHosts(): unknown {
    expect(asyncStorageMock.setItem).toHaveBeenCalledTimes(1)
    const [key, value] = asyncStorageMock.setItem.mock.calls[0]!
    expect(key).toBe('quirky:hosts')
    return JSON.parse(value)
  }

  it('commits the phone name and endpoint together in a single write', async () => {
    asyncStorageMock.getItem.mockResolvedValue(JSON.stringify(stored))

    await updateHostNameAndEndpoint('host-1', {
      personalName: 'Home Desk',
      endpoint: 'ws://192.168.1.10:6768'
    })

    expect(writtenHosts()).toEqual([
      {
        ...stored[0],
        name: 'Home Desk',
        personalName: 'Home Desk',
        endpoint: 'ws://192.168.1.10:6768'
      },
      legacyOverride(stored[1]!)
    ])
  })

  it('updates only the provided field', async () => {
    asyncStorageMock.getItem.mockResolvedValue(JSON.stringify(stored))

    await updateHostNameAndEndpoint('host-1', { personalName: 'Home Desk' })

    expect(writtenHosts()).toEqual([
      { ...stored[0], name: 'Home Desk', personalName: 'Home Desk' },
      legacyOverride(stored[1]!)
    ])
  })

  it('rewrites only the endpoint when the name is omitted', async () => {
    asyncStorageMock.getItem.mockResolvedValue(JSON.stringify(stored))

    await updateHostNameAndEndpoint('host-1', { endpoint: 'ws://192.168.1.10:6768' })

    expect(writtenHosts()).toEqual([
      { ...legacyOverride(stored[0]!), endpoint: 'ws://192.168.1.10:6768' },
      legacyOverride(stored[1]!)
    ])
  })

  it('throws and writes nothing when the host is missing', async () => {
    asyncStorageMock.getItem.mockResolvedValue('[]')

    await expect(updateHostNameAndEndpoint('missing', { personalName: 'Renamed' })).rejects.toThrow(
      'Host not found'
    )
    expect(asyncStorageMock.setItem).not.toHaveBeenCalled()
  })
})

describe('a host paired by a build that used relay routing', () => {
  const OLD_ENDPOINT = 'ws://192.168.1.10:6768'
  const storage = new Map<string, string>()

  beforeEach(() => {
    resetHostStoreForTests()
    storage.clear()
    storage.set(
      'quirky:hosts',
      JSON.stringify([
        { id: 'host-1', name: 'Desk', endpoint: OLD_ENDPOINT, publicKeyB64: 'pk', lastConnected: 1 }
      ])
    )
    storage.set(
      'quirky:mobile-relay:host-overlays:v2',
      JSON.stringify([
        {
          v: 2,
          hostId: 'host-1',
          endpoints: [{ id: 'relay-primary', kind: 'relay', url: 'wss://relay-c1.example/v1/id' }],
          relayHostId: 'AbCdEf0123_-xyZ9',
          relay: { v: 1, cellUrl: 'https://relay-c1.example', relayHostId: 'AbCdEf0123_-xyZ9' }
        }
      ])
    )
    asyncStorageMock.getItem
      .mockReset()
      .mockImplementation(async (key: string) => storage.get(key) ?? null)
    secureStoreMock.getItemAsync.mockResolvedValue('device-token')
  })

  it('loads on its direct endpoint and ignores the stored relay routing', async () => {
    const [host] = await loadHosts()

    expect(host).toEqual({
      id: 'host-1',
      name: 'Desk',
      personalName: 'Desk',
      endpoint: OLD_ENDPOINT,
      publicKeyB64: 'pk',
      lastConnected: 1,
      deviceToken: 'device-token'
    })
  })
})
