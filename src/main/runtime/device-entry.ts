import type { DeviceScope } from '../../shared/runtime-types'
import type { MobilePushRegistration } from '../../shared/mobile-push-contract'
import type { RuntimePairingReach } from '../../shared/runtime-pairing-reach'
import type { RuntimeDeviceGrant } from './rpc/rpc-method-permission'
import type { NetworkSourceClass } from './rpc/network-source-class'

export type DeviceEntry = {
  deviceId: string
  name: string
  // Why: token rows only; a keyed row has no bearer, so an older build finds nothing to match (inert).
  token?: string
  scope: DeviceScope
  pairedAt: number
  lastSeenAt: number
  // Where its latest direct connection came from; absent until one after this field shipped.
  lastSourceClass?: NetworkSourceClass
  // Why: STA-2370 — a grant minted for "This computer only" proves nothing about off-host reach when its
  // client connects, so the bind decision must be able to tell it apart from a LAN/phone grant.
  pairingReach?: RuntimePairingReach
  followDirectAddress?: true
  // Why: survives a desktop restart so the host can keep pushing without the phone
  // re-registering. Absent on every registry written before background push existed.
  pushRegistration?: MobilePushRegistration
  // Why: the phone's last connection declared it words chat rows as Chat; absent on every older row means the engine label.
  chatProviderIdentity?: true
  // Why: a phone relayed by a paired desktop is that desktop's child; it dies with the parent's grant.
  parentDeviceId?: string
  phoneKey?: string
  // Why: administrative permissions are granted only when pairing; absent on older rows means none.
  grants?: RuntimeDeviceGrant[]
  // Why: authenticated sockets are bound to this; a credential change bumps it. Absent = 0.
  credentialRevision?: number
  // Why: orchestration ownership survives a credential change. Absent = sha256(token).
  callerFingerprint?: string
  // Why: absent = token row. A keyed row authenticates only by a proof from this public key.
  credentialKind?: 'device-key'
  devicePublicKeyB64?: string
  // The token row this installation migrated from; that row stays for its other holders.
  forkedFrom?: string
  // Session-only browser key (memory only); the row is dropped on host restart and after idling.
  ephemeral?: true
  // A never-seen offer stops authenticating here; absent (older rows, headless offers) never expires.
  offerExpiresAt?: number
  // Minted as a pairing offer by a host that can exchange it; clients that never exchange keep using it.
  ticket?: true
  // Client-chosen replacement; first sign-in with it retires the pairing token (see pairing-ticket-exchange.ts).
  exchangeToken?: string
  // First sign-in with a ticket; exchange is offered only shortly after it.
  ticketFirstSeenAt?: number
  // Minted by `quirky pair`: a client that signs in but never exchanges loses the code when the window closes.
  retireUnexchangedTicket?: true
  // A plain-http browser re-registers a session-only key from this link on each page load.
  servesSessionBrowsers?: true
  // Last sign-in used the older E2EE framing (set then; a v2 sign-in clears it). Local-only notice data.
  legacyE2EEAuthAt?: number
  // Its own client signed in with E2EE v2, so legacy sign-ins (forced downgrades, replays) are refused.
  requiresE2EEV2?: true
}

/** A row that authenticates by bearer token: every pairing offer and delegated child. */
export type TokenDeviceEntry = DeviceEntry & { token: string }

export type DeviceKeyLookup =
  | { kind: 'found'; device: DeviceEntry & { devicePublicKeyB64: string } }
  | { kind: 'unknown' }
  // The row exists but has no usable key: never a revocation verdict.
  | { kind: 'not-keyed' }
  | { kind: 'unavailable' }

// Why: a never-scanned token row is a pairing offer; keyed rows are never offers or rotated away.
export function isPendingTokenRow(device: DeviceEntry): device is TokenDeviceEntry {
  return (
    device.lastSeenAt === 0 && device.token !== undefined && device.credentialKind === undefined
  )
}

export function isExpiredPairingOffer(device: DeviceEntry, now: number): boolean {
  return (
    device.lastSeenAt === 0 && device.offerExpiresAt !== undefined && device.offerExpiresAt <= now
  )
}

/**
 * The token row for `token`, or null. Sightings in `seen` still count when their persist failed,
 * or a connected client would be locked out of its own expired offer.
 */
export function findTokenDevice(
  devices: readonly DeviceEntry[],
  token: string,
  seen: ReadonlySet<string> = new Set(),
  now = Date.now()
): DeviceEntry | null {
  const device =
    token &&
    devices.find(
      (d) => d.credentialKind === undefined && (d.token === token || d.exchangeToken === token)
    )
  return device && (!isExpiredPairingOffer(device, now) || seen.has(device.deviceId))
    ? device
    : null
}

export function sameGrants(entry: DeviceEntry, grants: readonly RuntimeDeviceGrant[]): boolean {
  const current = entry.grants ?? []
  return current.length === grants.length && current.every((grant) => grants.includes(grant))
}

// Why: "unknown" must mean "readable and absent" — clients delete their key only on that verdict.
export function lookupDeviceKeyRow(device: DeviceEntry | null): DeviceKeyLookup {
  if (!device) {
    return { kind: 'unknown' }
  }
  return device.credentialKind === 'device-key' && device.devicePublicKeyB64
    ? { kind: 'found', device: { ...device, devicePublicKeyB64: device.devicePublicKeyB64 } }
    : { kind: 'not-keyed' }
}

export type AuthenticatedPrincipalBinding = {
  deviceId: string
  credentialRevision: number
  deviceToken?: string
}

export function isStillAuthenticated(
  device: DeviceEntry,
  principal: AuthenticatedPrincipalBinding
): boolean {
  return (
    (device.credentialRevision ?? 0) === principal.credentialRevision &&
    (principal.deviceToken === undefined ||
      device.token === principal.deviceToken ||
      // Signed in with the replacement while retiring the pairing token failed to persist.
      device.exchangeToken === principal.deviceToken) &&
    // Why: a keyed socket must not survive its row turning back into (or being replaced by) a token row.
    (principal.deviceToken !== undefined || device.credentialKind === 'device-key')
  )
}
