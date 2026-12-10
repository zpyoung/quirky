import type { DeviceEntry } from './device-entry'

/** The E2EE framing a sign-in used; absent for sightings that are not sign-ins (e.g. disconnects). */
export type DeviceSightingFraming = 'legacy' | 'v2'

/**
 * Record a sighting; a legacy sign-in marks the row for the "older encryption" notice, a v2 one
 * clears it. A v2 sign-in on a token only one client holds also makes the row require v2.
 */
export function withDeviceSighting(
  device: DeviceEntry,
  seenAt: number,
  framing?: DeviceSightingFraming
): DeviceEntry {
  if (framing === 'legacy') {
    return { ...device, lastSeenAt: seenAt, legacyE2EEAuthAt: seenAt }
  }
  if (framing === 'v2') {
    const { legacyE2EEAuthAt: _cleared, ...rest } = device
    return {
      ...rest,
      lastSeenAt: seenAt,
      ...(isSingleHolderToken(device) ? { requiresE2EEV2: true } : {})
    }
  }
  return { ...device, lastSeenAt: seenAt }
}

// Why: a pairing code (ticket, or a row from before tickets) may also sit in older clients that only
// speak legacy; a token swapped in by the exchange (credential revision > 0) belongs to one client.
function isSingleHolderToken(device: DeviceEntry): boolean {
  return (
    device.token !== undefined && device.ticket !== true && (device.credentialRevision ?? 0) > 0
  )
}

/** Whether the device's most recent sign-in used the older E2EE framing. */
export function usesLegacyE2EE(device: DeviceEntry): boolean {
  return typeof device.legacyE2EEAuthAt === 'number'
}
