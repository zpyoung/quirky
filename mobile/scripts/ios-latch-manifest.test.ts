import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  getHostE2EEV2Requirement,
  hydrateE2EEV2HostLatch,
  latchHostToE2EEV2,
  resetE2EEV2HostLatchForTests
} from '../src/transport/e2ee-v2-host-latch'

const native = vi.hoisted(() => ({ multiGet: vi.fn(), multiSet: vi.fn() }))
vi.mock('react-native', () => ({
  NativeModules: {},
  TurboModuleRegistry: { get: (name: string) => (name === 'RNCAsyncStorage' ? native : null) }
}))
vi.mock('@react-native-async-storage/async-storage', () =>
  import('../node_modules/@react-native-async-storage/async-storage/src/AsyncStorage.native')
)

const receipt = process.env.QUIRKY_IOS_LATCH_NATIVE_RECEIPT
if (!receipt) {
  throw new Error('Expected a native scratch fixture receipt')
}
const records = new Map<string, unknown[]>(
  readFileSync(receipt, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const { scenario, response } = JSON.parse(line)
      return [scenario, response]
    })
)
const pin = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
const newPin = Buffer.alloc(32, 1).toString('base64')

describe('pinned AsyncStorage native result through the phone latch', () => {
  it.each([
    ['fresh', 'not-latched', 'not-latched'],
    ['empty', 'not-latched', 'not-latched'],
    ['prior-pin', 'v2-required', 'not-latched'],
    ['old-directory', 'v2-required', 'not-latched'],
    ['old-marker', 'v2-required', 'quarantined'],
    ['truncated', 'read-error', 'read-error'],
    ['wrong-shape', 'read-error', 'read-error'],
    ['wrong-value', 'read-error', 'read-error'],
    ['non-utf8', 'read-error', 'read-error'],
    ['orphaned-file', 'read-error', 'read-error'],
    ['missing-spill', 'read-error', 'read-error'],
    ['present-spill', 'v2-required', 'not-latched']
  ])('%s retains %s and %s', async (scenario, known, unknown) => {
    resetE2EEV2HostLatchForTests()
    native.multiGet.mockReset()
    native.multiSet.mockReset()
    const response = records.get(scenario)
    if (!response) {
      throw new Error(`Missing fixture: ${scenario}`)
    }
    native.multiGet.mockImplementation((_keys, callback) => callback(...response))
    await hydrateE2EEV2HostLatch()
    expect(getHostE2EEV2Requirement(pin)).toBe(known)
    expect(getHostE2EEV2Requirement(newPin)).toBe(unknown)
    if (unknown !== 'not-latched') {
      latchHostToE2EEV2(newPin)
      await hydrateE2EEV2HostLatch()
      expect(getHostE2EEV2Requirement(newPin)).toBe('v2-required')
      expect(native.multiSet).not.toHaveBeenCalled()
    }
  })
})
