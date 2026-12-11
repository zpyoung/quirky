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
const hostPin = 'ERERERERERERERERERERERERERERERERERERERERERE='
const otherPin = 'IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI='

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
      let resolve!: (rows: InventoryRows) => void
      vi.mocked(AsyncStorage.multiGet).mockReturnValueOnce(
        new Promise<InventoryRows>((done) => (resolve = done))
      )
      const policy = createDirectE2EEFramingPolicy(hostPin)
      policy.noteV2HelloRefused()
      expect(getHostE2EEV2Requirement(hostPin)).toBe('loading')
      expect(policy.framingForNextDial()).toBe('v2')
      expect(policy.helloRefusalIsAuthFailure()).toBe(false)

      resolve(snapshot(stored))
      await hydrateE2EEV2HostLatch()
      expect(getHostE2EEV2Requirement(hostPin)).toBe('not-latched')
      expect(policy.framingForNextDial()).toBe('legacy')
    }
  )

  it('unions a latch recorded before hydration with the saved pins', async () => {
    vi.mocked(AsyncStorage.multiGet).mockResolvedValueOnce(snapshot(JSON.stringify([otherPin])))
    latchHostToE2EEV2(hostPin)
    expect(getHostE2EEV2Requirement(hostPin)).toBe('v2-required')
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement(otherPin)).toBe('v2-required')
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(key, JSON.stringify([hostPin, otherPin]))
  })

  it('stays v2-only after a read error, then takes a successful read for the exact pin', async () => {
    vi.mocked(AsyncStorage.multiGet)
      .mockRejectedValueOnce(new Error('transient read failure'))
      .mockResolvedValueOnce(snapshot(JSON.stringify([hostPin])))
    const policy = createDirectE2EEFramingPolicy(hostPin)
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement(hostPin)).toBe('read-error')
    policy.noteV2HelloRefused()
    expect(policy.framingForNextDial()).toBe('v2')
    expect(policy.helloRefusalIsAuthFailure()).toBe(false)

    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement(hostPin)).toBe('v2-required')
    expect(policy.framingForNextDial()).toBe('v2')
    expect(policy.helloRefusalIsAuthFailure()).toBe(true)
    const other = createDirectE2EEFramingPolicy(otherPin)
    other.noteV2HelloRefused()
    expect(other.framingForNextDial()).toBe('legacy')
    expect(other.helloRefusalIsAuthFailure()).toBe(false)
  })

  it.each([
    ['empty stored string', '', null],
    ['truncated JSON', '["host-key"', null],
    ['wrong shape', 'null', null],
    ['invalid pin in JSON', '["not-a-pairing-pin"]', null],
    ['legacy recovery marker', '[]', JSON.stringify([hostPin])],
    ['malformed recovery marker', '[]', ''],
    ['lost inventory with recovery marker', null, '[]']
  ])('keeps %s quarantined without rewriting it', async (_name, stored, marker) => {
    vi.mocked(AsyncStorage.multiGet).mockResolvedValue(snapshot(stored, marker))
    const policy = createDirectE2EEFramingPolicy(hostPin)
    await hydrateE2EEV2HostLatch()
    policy.noteV2HelloRefused()

    expect(getHostE2EEV2Requirement(hostPin)).toBe('quarantined')
    expect(policy.framingForNextDial()).toBe('v2')
    expect(policy.helloRefusalIsAuthFailure()).toBe(false)
    policy.noteV2Authenticated()
    expect(getHostE2EEV2Requirement(hostPin)).toBe('v2-required')
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()

    resetE2EEV2HostLatchForTests()
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement(hostPin)).toBe('quarantined')
  })

  it('preserves a known v2 pin in a malformed inventory without attributing it to another host', async () => {
    vi.mocked(AsyncStorage.multiGet).mockResolvedValueOnce(snapshot(JSON.stringify([hostPin, 7])))
    await hydrateE2EEV2HostLatch()
    const known = createDirectE2EEFramingPolicy(hostPin)
    const other = createDirectE2EEFramingPolicy(otherPin)
    known.noteV2HelloRefused()
    other.noteV2HelloRefused()
    expect(known.helloRefusalIsAuthFailure()).toBe(true)
    expect(other.helloRefusalIsAuthFailure()).toBe(false)
    expect(known.framingForNextDial()).toBe('v2')
    expect(other.framingForNextDial()).toBe('v2')
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()
  })

  it('does not treat an incomplete storage response as evidence that no marker exists', async () => {
    vi.mocked(AsyncStorage.multiGet).mockResolvedValueOnce([[key, JSON.stringify([hostPin])]])
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement(hostPin)).toBe('v2-required')
    const other = createDirectE2EEFramingPolicy(otherPin)
    other.noteV2HelloRefused()
    expect(other.framingForNextDial()).toBe('v2')
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()
  })
})
