import { isExchangeDeviceToken } from '../../shared/pairing-ticket-exchange-contract'
import type { DeviceScope } from '../../shared/runtime-types'
import type { DeviceEntry } from './device-registry'
import { parseMobilePushRegistration } from '../../shared/mobile-push-contract'
import { isDevicePublicKeyB64 } from '../../shared/device-key-proof'
import { NETWORK_SOURCE_CLASSES } from './rpc/network-source-class'
import { RUNTIME_DEVICE_GRANTS, type RuntimeDeviceGrant } from './rpc/rpc-method-permission'

const GRANTABLE: ReadonlySet<string> = new Set(RUNTIME_DEVICE_GRANTS)

function isRuntimeDeviceGrant(value: unknown): value is RuntimeDeviceGrant {
  return typeof value === 'string' && GRANTABLE.has(value)
}

export function validGrants(value: unknown, scope: DeviceScope): RuntimeDeviceGrant[] | undefined {
  if (scope !== 'runtime' || !Array.isArray(value)) {
    return undefined
  }
  const grants = [...new Set(value.filter(isRuntimeDeviceGrant))].sort()
  return grants.length > 0 ? grants : undefined
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function normalizeLoadedDeviceRow(device: DeviceEntry): DeviceEntry {
  // Why: rows imported from an Quirky build can still carry hosted-relay fields; drop them.
  const {
    relayBinding: _relayBinding,
    mobilePairingConnectionMode: _connectionMode,
    ...row
  } = device as DeviceEntry & { relayBinding?: unknown; mobilePairingConnectionMode?: unknown }
  return {
    ...row,
    // Why: older registries only existed for phone pairing. Treat missing
    // scope as mobile so legacy device tokens do not gain new CLI powers.
    lastSourceClass: NETWORK_SOURCE_CLASSES.find((value) => value === device.lastSourceClass),
    scope: device.scope === 'runtime' ? 'runtime' : 'mobile',
    grants: validGrants(device.grants, device.scope === 'runtime' ? 'runtime' : 'mobile'),
    // Why: registries written before this field existed only ever held network-reach grants (phones and
    // LAN links), so a missing value must keep binding every interface on reconnect.
    pairingReach: device.pairingReach === 'this-computer' ? 'this-computer' : 'network',
    followDirectAddress:
      device.scope === 'mobile' &&
      device.pairingReach === 'network' &&
      device.followDirectAddress === true
        ? true
        : undefined,
    // Why: a malformed row must degrade to "no background push", never fail the load
    // and strand every paired device.
    pushRegistration: parseMobilePushRegistration(device.pushRegistration),
    chatProviderIdentity: device.chatProviderIdentity === true ? true : undefined,
    parentDeviceId: typeof device.parentDeviceId === 'string' ? device.parentDeviceId : undefined,
    phoneKey: typeof device.phoneKey === 'string' ? device.phoneKey : undefined,
    credentialRevision:
      typeof device.credentialRevision === 'number' &&
      Number.isSafeInteger(device.credentialRevision) &&
      device.credentialRevision > 0
        ? device.credentialRevision
        : undefined,
    callerFingerprint:
      typeof device.callerFingerprint === 'string' && device.callerFingerprint.length > 0
        ? device.callerFingerprint
        : undefined,
    // Why: an unreadable expiry fails open to the never-expiring offer older rows are.
    offerExpiresAt: isTimestamp(device.offerExpiresAt) ? device.offerExpiresAt : undefined,
    ticket: device.ticket === true ? true : undefined,
    exchangeToken: isExchangeDeviceToken(device.exchangeToken) ? device.exchangeToken : undefined,
    ticketFirstSeenAt: isTimestamp(device.ticketFirstSeenAt) ? device.ticketFirstSeenAt : undefined,
    retireUnexchangedTicket: device.retireUnexchangedTicket === true ? true : undefined,
    servesSessionBrowsers: device.servesSessionBrowsers === true ? true : undefined,
    legacyE2EEAuthAt: isTimestamp(device.legacyE2EEAuthAt) ? device.legacyE2EEAuthAt : undefined,
    requiresE2EEV2: device.requiresE2EEV2 === true ? true : undefined,
    ...validDeviceKeyFields(device)
  }
}

// Why: a malformed keyed row stays keyed (so it never falls back to a token) but cannot authenticate.
function validDeviceKeyFields(
  device: DeviceEntry
): Pick<DeviceEntry, 'credentialKind' | 'devicePublicKeyB64' | 'forkedFrom' | 'ephemeral'> {
  if (device.credentialKind !== 'device-key') {
    return {
      credentialKind: undefined,
      devicePublicKeyB64: undefined,
      forkedFrom: undefined,
      ephemeral: undefined
    }
  }
  return {
    credentialKind: 'device-key',
    devicePublicKeyB64: isDevicePublicKeyB64(device.devicePublicKeyB64)
      ? device.devicePublicKeyB64
      : undefined,
    forkedFrom: typeof device.forkedFrom === 'string' ? device.forkedFrom : undefined,
    ephemeral: device.ephemeral === true ? true : undefined
  }
}
