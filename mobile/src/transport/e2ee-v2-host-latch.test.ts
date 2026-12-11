import AsyncStorage from '@react-native-async-storage/async-storage'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { multiGet: vi.fn(), setItem: vi.fn() }
}))

import { createDirectE2EEFramingPolicy } from './direct-e2ee-framing-policy'
import {
  getHostE2EEV2Requirement,
  hydrateE2EEV2HostLatch,
  latchHostToE2EEV2,
  resetE2EEV2HostLatchForTests
} from './e2ee-v2-host-latch'

const key = 'quirky:e2ee-v2-hosts'
const markerKey = `${key}:fail-closed`

type InventoryRows = [string, string | null][]

function snapshot(stored: string | null = null, marker: string | null = null): InventoryRows {
  return [
    [key, stored],
    [markerKey, marker]
  ]
}

describe('E2EE v2 host latch', () => {
  beforeEach(() => {
    resetE2EEV2HostLatchForTests()
    vi.mocked(AsyncStorage.multiGet).mockReset().mockResolvedValue(snapshot())
    vi.mocked(AsyncStorage.setItem).mockReset().mockResolvedValue()
  })

  it.each([null, '[]'])(
    'permits existing legacy compatibility only after loading %s',
    async (stored) => {
      const { promise, resolve } = Promise.withResolvers<InventoryRows>()
      vi.mocked(AsyncStorage.multiGet).mockReturnValueOnce(promise)
      const policy = createDirectE2EEFramingPolicy('host-key')
      policy.noteV2HelloRefused()
      expect(getHostE2EEV2Requirement('host-key')).toBe('loading')
      expect(policy.framingForNextDial()).toBe('v2')
      expect(policy.helloRefusalIsAuthFailure()).toBe(false)

      resolve(snapshot(stored))
      await hydrateE2EEV2HostLatch()
      expect(getHostE2EEV2Requirement('host-key')).toBe('not-latched')
      expect(policy.framingForNextDial()).toBe('legacy')
    }
  )

  it('unions a latch recorded before hydration with the saved pins', async () => {
    vi.mocked(AsyncStorage.multiGet).mockResolvedValueOnce(snapshot('["existing"]'))
    latchHostToE2EEV2('host-key')
    expect(getHostE2EEV2Requirement('host-key')).toBe('v2-required')
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement('existing')).toBe('v2-required')
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(key, '["host-key","existing"]')
  })

  it('stays v2-only after a read error, then takes a successful read for the exact pin', async () => {
    vi.mocked(AsyncStorage.multiGet)
      .mockRejectedValueOnce(new Error('transient read failure'))
      .mockResolvedValueOnce(snapshot('["host-key"]'))
    const policy = createDirectE2EEFramingPolicy('host-key')
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement('host-key')).toBe('read-error')
    policy.noteV2HelloRefused()
    expect(policy.framingForNextDial()).toBe('v2')
    expect(policy.helloRefusalIsAuthFailure()).toBe(false)

    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement('host-key')).toBe('v2-required')
    expect(policy.framingForNextDial()).toBe('v2')
    expect(policy.helloRefusalIsAuthFailure()).toBe(true)
    const other = createDirectE2EEFramingPolicy('another-host')
    other.noteV2HelloRefused()
    expect(other.framingForNextDial()).toBe('legacy')
    expect(other.helloRefusalIsAuthFailure()).toBe(false)
  })

  it.each([
    ['empty stored string', '', null],
    ['truncated JSON', '["host-key"', null],
    ['wrong shape', 'null', null],
    ['legacy recovery marker', '[]', '["host-key"]'],
    ['malformed recovery marker', '[]', ''],
    ['lost inventory with recovery marker', null, '[]']
  ])('keeps %s quarantined without rewriting it', async (_name, stored, marker) => {
    vi.mocked(AsyncStorage.multiGet).mockResolvedValue(snapshot(stored, marker))
    const policy = createDirectE2EEFramingPolicy('host-key')
    await hydrateE2EEV2HostLatch()
    policy.noteV2HelloRefused()

    expect(getHostE2EEV2Requirement('host-key')).toBe('quarantined')
    expect(policy.framingForNextDial()).toBe('v2')
    expect(policy.helloRefusalIsAuthFailure()).toBe(false)
    policy.noteV2Authenticated()
    expect(getHostE2EEV2Requirement('host-key')).toBe('v2-required')
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()

    resetE2EEV2HostLatchForTests()
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement('host-key')).toBe('quarantined')
  })

  it('preserves a known v2 pin in a malformed inventory without attributing it to another host', async () => {
    vi.mocked(AsyncStorage.multiGet).mockResolvedValueOnce(snapshot('["host-key",7]'))
    await hydrateE2EEV2HostLatch()
    const known = createDirectE2EEFramingPolicy('host-key')
    const other = createDirectE2EEFramingPolicy('another-host')
    known.noteV2HelloRefused()
    other.noteV2HelloRefused()
    expect(known.helloRefusalIsAuthFailure()).toBe(true)
    expect(other.helloRefusalIsAuthFailure()).toBe(false)
    expect(known.framingForNextDial()).toBe('v2')
    expect(other.framingForNextDial()).toBe('v2')
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()
  })
})
