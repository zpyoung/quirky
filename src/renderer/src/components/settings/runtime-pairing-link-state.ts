import type { RuntimePairingReach } from '../../../../shared/runtime-pairing-reach'
import type { GlobalSettings } from '../../../../shared/global-settings-types'

export const RUNTIME_PAIRING_LOOPBACK_ADDRESS = '127.0.0.1'

export type RuntimePairingIntent = 'another' | 'local' | 'custom'

export type RuntimePairingInterface = NonNullable<GlobalSettings['runtimePairingInterface']>

// Returns the stored object itself so store selectors stay referentially stable.
export function readRuntimePairingInterface(
  saved: GlobalSettings['runtimePairingInterface']
): RuntimePairingInterface | null {
  return typeof saved?.name === 'string' && typeof saved.address === 'string' && saved.address
    ? saved
    : null
}

export function resolveAnotherDeviceAddress(
  interfaces: readonly RuntimePairingInterface[],
  selectedAddress: string,
  chosen: RuntimePairingInterface | null
): string {
  if (interfaces.some((iface) => iface.address === selectedAddress)) {
    return selectedAddress
  }
  if (!chosen || interfaces.length === 0) {
    return interfaces[0]?.address ?? ''
  }
  if (interfaces.some((iface) => iface.address === chosen.address)) {
    return chosen.address
  }
  // Why: follow the chosen interface by name when its IPv4 changed; while it is absent (Thunderbolt Bridge
  // dropout), hold its address so new links are not silently pointed at the top-ranked interface instead.
  return interfaces.find((iface) => iface.name === chosen.name)?.address ?? chosen.address
}

// The chosen interface at its new address when `address` is where the resolver followed it, so callers can persist it.
export function followedRuntimePairingInterface(
  interfaces: readonly RuntimePairingInterface[],
  address: string,
  chosen: RuntimePairingInterface | null
): RuntimePairingInterface | null {
  if (!chosen || address === chosen.address) {
    return null
  }
  return interfaces.some((iface) => iface.name === chosen.name && iface.address === address)
    ? { name: chosen.name, address }
    : null
}

// Why: only "This computer only" declines off-host reach. Custom is the SSH-tunnel/reverse-proxy field, so
// even a loopback-looking custom address (`127.0.0.1:8443`) needs the listener open behind the tunnel.
export function runtimePairingReachForIntent(intent: RuntimePairingIntent): RuntimePairingReach {
  return intent === 'local' ? 'this-computer' : 'network'
}

export type RuntimePairingUrlGeneratorProps = {
  framed?: boolean
  showHeader?: boolean
  showGeneratorForm?: boolean
}

// Why: pairing tokens remain in the main-process registry, so the last link can
// survive settings navigation without writing credential material to storage.
export const runtimePairingLinkCache: {
  selectedAddress: string
  customAddress: string
  intent: RuntimePairingIntent
  generatedAddress: string | null
  runtimePairingUrl: string | null
  webClientUrl: string | null
  runtimePairingDeviceId: string | null
  expiresAt: number | null
} = {
  selectedAddress: '',
  customAddress: '',
  intent: 'another',
  generatedAddress: null,
  runtimePairingUrl: null,
  webClientUrl: null,
  runtimePairingDeviceId: null,
  expiresAt: null
}

export function clearGeneratedRuntimePairingLink(): void {
  runtimePairingLinkCache.runtimePairingUrl = null
  runtimePairingLinkCache.webClientUrl = null
  runtimePairingLinkCache.runtimePairingDeviceId = null
  runtimePairingLinkCache.generatedAddress = null
  runtimePairingLinkCache.expiresAt = null
}

export function cacheGeneratedRuntimePairingLink(args: {
  address: string
  pairingUrl: string
  webClientUrl: string | null
  deviceId: string
  expiresAt: number | null
}): void {
  runtimePairingLinkCache.runtimePairingUrl = args.pairingUrl
  runtimePairingLinkCache.webClientUrl = args.webClientUrl
  runtimePairingLinkCache.runtimePairingDeviceId = args.deviceId
  runtimePairingLinkCache.generatedAddress = args.address
  runtimePairingLinkCache.expiresAt = args.expiresAt
}

export function selectRuntimePairingIntent(
  intent: RuntimePairingIntent,
  networkInterfaces: readonly RuntimePairingInterface[],
  customAddress: string,
  chosenInterface: RuntimePairingInterface | null
): string {
  runtimePairingLinkCache.intent = intent
  const selectedAddress =
    intent === 'local'
      ? RUNTIME_PAIRING_LOOPBACK_ADDRESS
      : intent === 'another'
        ? resolveAnotherDeviceAddress(networkInterfaces, '', chosenInterface)
        : customAddress
  runtimePairingLinkCache.selectedAddress = selectedAddress
  return selectedAddress
}
