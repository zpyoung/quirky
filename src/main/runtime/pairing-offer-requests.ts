/** Pairing offers requested by this host's owner: the desktop's Settings and `quirky pair` mint the same offers. */
import { isIP } from 'node:net'
import { isPairingWildcardHostname } from '../../shared/network/pairing-url'
import type {
  PairingCreateOfferParams,
  PairingCreateOfferResult
} from '../../shared/pairing-create-offer-contract'
import { classifyRemotePairingHostname } from '../../shared/remote-pairing-address'
import type { RuntimePairingReach } from '../../shared/runtime-pairing-reach'
import { renderServePairingQr } from '../server/serve-pairing-output'
import { NETWORK_EXPOSURE_FAILED_GUIDANCE } from './network-exposure-guidance'
import { MOBILE_PAIRING_OFFER_TTL_MS, RUNTIME_PAIRING_OFFER_TTL_MS } from './pairing-offer-expiry'
import {
  INVALID_PAIRING_ENDPOINT_GUIDANCE,
  resolveAdvertisedPairingEndpoint
} from './pairing-endpoint'
import {
  getDefaultPairingAddress,
  type DefaultRouteInterfaceLookup
} from './pairing-network-interfaces'
import type { RuntimeDeviceGrant } from './rpc/rpc-method-permission'
import type { RuntimeRpcPairing } from './runtime-rpc/runtime-rpc-pairing'
import {
  pairingUnavailable,
  type RuntimePairingOffer,
  WEBSOCKET_UNAVAILABLE_GUIDANCE
} from './runtime-rpc/runtime-rpc-pairing-types'
import { getWindowsDefaultRouteInterfaceNames } from './windows-default-route-interfaces'

type ListenerPairingServer = Pick<
  RuntimeRpcPairing,
  'getPairingListenerEndpoint' | 'createPairingOffer'
>

type PairingOfferServer = ListenerPairingServer &
  Pick<
    RuntimeRpcPairing,
    'getWebSocketEndpoint' | 'getNetworkExposureBindHost' | 'ensureNetworkExposure'
  > & {
    createMobilePairingOffer(args: {
      address?: string | null
      followDirectAddress?: boolean
      name?: string
      rotate?: boolean
      offerTtlMs?: number
      retireUnexchangedTicket?: boolean
    }): Promise<RuntimePairingOffer>
  }

const NO_PAIRING_ADDRESS_GUIDANCE =
  'No reachable network address is available for pairing. Connect to Wi‑Fi or Tailscale, or pick an address manually.'

function isLoopbackPairingHost(host: string): boolean {
  const hostname = host.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    (isIP(hostname) !== 0 && classifyRemotePairingHostname(hostname) === 'loopback')
  )
}

type ListenerPairingArgs = {
  address?: string | null
  scope: 'mobile' | 'runtime'
  name: string
  rotate?: boolean
  grants?: readonly RuntimeDeviceGrant[]
  offerTtlMs?: number
  retireUnexchangedTicket?: boolean
}

async function createListenerPairingOffer(
  server: ListenerPairingServer,
  args: ListenerPairingArgs,
  lookup: DefaultRouteInterfaceLookup | undefined,
  thisComputerOnly = false
): Promise<RuntimePairingOffer> {
  const listener = server.getPairingListenerEndpoint()
  if (listener === null) {
    return pairingUnavailable('websocket_unavailable', WEBSOCKET_UNAVAILABLE_GUIDANCE)
  }
  const bindHost = new URL(listener).hostname
  const wildcard = isPairingWildcardHostname(bindHost)
  let address = args.address
  if (address === undefined || address === null) {
    address = bindHost
    if (wildcard && thisComputerOnly) {
      address = bindHost === '[::]' ? '::1' : '127.0.0.1'
    } else if (wildcard) {
      address = await getDefaultPairingAddress(bindHost.replace(/^\[|\]$/g, ''), lookup)
    }
  }
  if (address === null) {
    return pairingUnavailable('invalid_advertised_endpoint', NO_PAIRING_ADDRESS_GUIDANCE)
  }
  if (!address.trim()) {
    return pairingUnavailable('invalid_advertised_endpoint', INVALID_PAIRING_ENDPOINT_GUIDANCE)
  }
  const advertised = resolveAdvertisedPairingEndpoint(listener, address)
  if (!advertised.ok) {
    return pairingUnavailable(advertised.reason, advertised.guidance)
  }
  const local = isLoopbackPairingHost(new URL(advertised.endpoint).hostname)
  if (!local && (thisComputerOnly || isLoopbackPairingHost(bindHost))) {
    return pairingUnavailable(
      'network_pairing_unavailable',
      thisComputerOnly
        ? 'This computer only requires a loopback address.'
        : 'Quirky is listening on loopback only. Use a same-computer address, or enable network pairing in desktop Settings or configure the server bind explicitly.'
    )
  }
  if (server.getPairingListenerEndpoint() !== listener) {
    return pairingUnavailable('websocket_unavailable', WEBSOCKET_UNAVAILABLE_GUIDANCE)
  }
  return server.createPairingOffer({
    ...args,
    address: advertised.endpoint,
    reach: local ? 'this-computer' : 'network',
    followDirectAddress: args.address === undefined && wildcard && !local
  })
}

async function pairingAddress(
  server: PairingOfferServer,
  address: string | undefined,
  lookup: DefaultRouteInterfaceLookup
): Promise<string | null> {
  // Why: an explicit address supports overlay networks the default LAN candidate cannot reach.
  return address ?? (await getDefaultPairingAddress(server.getNetworkExposureBindHost(), lookup))
}

export async function requestMobilePairingOffer(
  server: PairingOfferServer,
  args: {
    address?: string
    useDefaultAddress?: boolean
    rotate?: boolean
    // Unset leaves the offer without an expiry, as headless serve/quirkyd mint.
    offerTtlMs?: number
    retireUnexchangedTicket?: boolean
  },
  lookup: DefaultRouteInterfaceLookup = getWindowsDefaultRouteInterfaceNames
): Promise<RuntimePairingOffer> {
  const address = args.useDefaultAddress ? undefined : args.address
  const ip = await pairingAddress(server, address, lookup)
  if (!ip?.trim()) {
    return pairingUnavailable('invalid_advertised_endpoint', NO_PAIRING_ADDRESS_GUIDANCE)
  }
  // Why: reuse never-scanned tokens until explicit rotation; authenticated entries remain independent.
  return await server.createMobilePairingOffer({
    address: ip,
    followDirectAddress: address === undefined,
    rotate: args.rotate,
    name: `Mobile ${new Date().toLocaleDateString()}`,
    offerTtlMs: args.offerTtlMs,
    ...(args.retireUnexchangedTicket ? { retireUnexchangedTicket: true } : {})
  })
}

export async function requestRuntimePairingOffer(
  server: PairingOfferServer,
  args: {
    address?: string
    rotate?: boolean
    reach?: RuntimePairingReach
    grants?: readonly RuntimeDeviceGrant[]
    offerTtlMs?: number
    retireUnexchangedTicket?: boolean
  },
  lookup: DefaultRouteInterfaceLookup = getWindowsDefaultRouteInterfaceNames
): Promise<RuntimePairingOffer> {
  const offerArgs = {
    address: args.address,
    rotate: args.rotate,
    name: `Runtime ${new Date().toLocaleDateString()}`,
    scope: 'runtime' as const,
    grants: args.grants,
    offerTtlMs: args.offerTtlMs,
    ...(args.retireUnexchangedTicket ? { retireUnexchangedTicket: true } : {})
  }
  if (args.reach !== 'network') {
    return createListenerPairingOffer(server, offerArgs, lookup, args.reach === 'this-computer')
  }
  const ip = await pairingAddress(server, args.address, lookup)
  if (!ip?.trim()) {
    return pairingUnavailable('invalid_advertised_endpoint', NO_PAIRING_ADDRESS_GUIDANCE)
  }
  const listener = server.getWebSocketEndpoint()
  if (listener === null) {
    return pairingUnavailable('websocket_unavailable', WEBSOCKET_UNAVAILABLE_GUIDANCE)
  }
  const advertised = resolveAdvertisedPairingEndpoint(listener, ip)
  if (!advertised.ok) {
    return pairingUnavailable(advertised.reason, advertised.guidance)
  }
  try {
    await server.ensureNetworkExposure()
  } catch (error) {
    console.error('[mobile] Network exposure failed while creating a runtime pairing offer:', error)
    return pairingUnavailable('network_exposure_failed', NETWORK_EXPOSURE_FAILED_GUIDANCE)
  }
  return server.createPairingOffer({ ...offerArgs, address: ip, reach: 'network' })
}

// Why: a `quirky pair` code sits in terminal scrollback and logs, so it expires like a desktop UI offer.
function ownerOfferTtlMs(params: PairingCreateOfferParams, defaultTtlMs: number): number {
  return params.ttlSeconds === undefined ? defaultTtlMs : params.ttlSeconds * 1000
}

export async function createOwnerPairingOffer(
  server: ListenerPairingServer,
  params: PairingCreateOfferParams,
  lookup?: DefaultRouteInterfaceLookup
): Promise<PairingCreateOfferResult> {
  const mobile = params.scope === 'mobile'
  const offer = await createListenerPairingOffer(
    server,
    {
      address: params.address,
      name: `${mobile ? 'Mobile' : 'Runtime'} ${new Date().toLocaleDateString()}`,
      scope: params.scope,
      rotate: params.rotate,
      grants: params.grantDesktopControl ? ['desktop-control'] : [],
      offerTtlMs: ownerOfferTtlMs(
        params,
        mobile ? MOBILE_PAIRING_OFFER_TTL_MS : RUNTIME_PAIRING_OFFER_TTL_MS
      ),
      retireUnexchangedTicket: true
    },
    lookup
  )
  if (!offer.available) {
    return { available: false, reason: offer.reason, guidance: offer.guidance }
  }
  return {
    available: true,
    scope: params.scope,
    pairingUrl: offer.pairingUrl,
    endpoint: offer.endpoint,
    deviceId: offer.deviceId,
    webClientUrl: offer.webClientUrl,
    qr: mobile ? await renderServePairingQr(offer.pairingUrl) : null
  }
}
