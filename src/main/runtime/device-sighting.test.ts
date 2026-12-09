import { describe, expect, it } from 'vitest'
import type { DeviceEntry } from './device-entry'
import { withDeviceSighting } from './device-sighting'

const row: DeviceEntry = {
  deviceId: 'device-1',
  name: 'Laptop',
  token: 'token',
  scope: 'runtime',
  pairedAt: 1,
  lastSeenAt: 1
}

describe('withDeviceSighting', () => {
  it('requires v2 only for a token one client holds, after that client signed in with v2', () => {
    const exchanged: DeviceEntry = { ...row, credentialRevision: 1 }
    expect(withDeviceSighting(exchanged, 2, 'v2').requiresE2EEV2).toBe(true)
    expect(withDeviceSighting(exchanged, 2, 'legacy').requiresE2EEV2).toBeUndefined()
    // A pairing code, or a row from before tickets, may also sit in older legacy-only clients.
    expect(withDeviceSighting({ ...row, ticket: true }, 2, 'v2').requiresE2EEV2).toBeUndefined()
    expect(withDeviceSighting(row, 2, 'v2').requiresE2EEV2).toBeUndefined()
    // Once set, a later sighting keeps it.
    const required = withDeviceSighting(exchanged, 2, 'v2')
    expect(withDeviceSighting(required, 3).requiresE2EEV2).toBe(true)
  })
})
