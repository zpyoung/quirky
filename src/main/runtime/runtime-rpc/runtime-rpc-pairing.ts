import type { RuntimeDeviceGrant } from '../rpc/rpc-caller-scope'
import type { DeviceRegistry, DeviceScope, TokenDeviceEntry } from '../device-registry'
import type { E2EEKeypair } from '../e2ee-keypair'
import type { DesktopPairingNotification } from '../../../shared/desktop-pairing-notification'
import type { MobileSocketWiring } from '../rpc/mobile-socket-wiring'
import { encodePairingOffer, PAIRING_OFFER_VERSION } from '../../../shared/pairing'
import type { RuntimePairingReach } from '../../../shared/runtime-pairing-reach'
import { resolveAdvertisedPairingEndpoint } from '../pairing-endpoint'
import { canFollowMobileDirectAddress } from '../../../shared/mobile-direct-address'
import { RuntimeRpcNetworkExposure } from './runtime-rpc-network-exposure'
import {
  createWebClientUrl,
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type RuntimePairingOffer,
  WEBSOCKET_UNAVAILABLE_GUIDANCE
} from './runtime-rpc-pairing-types'

export class RuntimeRpcPairing extends RuntimeRpcNetworkExposure {
  getDeviceRegistry(): DeviceRegistry | null {
    return this.deviceRegistry
  }

  getE2EEPublicKey(): string | null {
    return this.e2eeKeypair?.publicKeyB64 ?? null
  }

  getE2EEKeypair(): E2EEKeypair | null {
    return this.e2eeKeypair
  }

  getMobileSocketWiring(): MobileSocketWiring | null {
    return this.mobileSocketWiring
  }

  // Why: only the desktop shell can surface UI; headless serve leaves this unset.
  setOnUnpairedDeviceAuthFailure(callback: (() => void) | null): void {
    this.onUnpairedDeviceAuthFailure = callback
  }

  // Why: only the desktop shell surfaces pairing notices; headless serve leaves this unset.
  setOnDesktopPairingNotification(
    callback: ((notification: DesktopPairingNotification) => void) | null
  ): void {
    this.onDesktopPairingNotification = callback
  }

  getWebSocketEndpoint(): string | null {
    const ws = this.transports.find((t) => t.kind === 'websocket')
    return ws?.endpoint ?? null
  }

  getPairingListenerEndpoint(): string | null {
    return this.stopping || this.networkExposurePromise ? null : this.getWebSocketEndpoint()
  }

  createPairingOffer(args: {
    address?: string | null
    followDirectAddress?: boolean
    name?: string
    rotate?: boolean
    scope?: DeviceScope
    // Why: STA-2370 — recorded on the grant so a "This computer only" client reconnecting cannot make the
    // next launch bind every interface. Defaults to network reach, which is what every other caller means.
    reach?: RuntimePairingReach
    // Why: administrative permissions exist only when granted here, never added to a paired device later.
    grants?: readonly RuntimeDeviceGrant[]
    // Why: absent keeps headless serve's startup offers valid until scanned.
    offerTtlMs?: number
    retireUnexchangedTicket?: boolean
  }): RuntimePairingOffer {
    if (this.pairingInitializationFailure) {
      return this.pairingInitializationFailure
    }
    const rawEndpoint = this.getWebSocketEndpoint()
    if (!rawEndpoint) {
      return pairingUnavailable('websocket_unavailable', WEBSOCKET_UNAVAILABLE_GUIDANCE)
    }
    if (!this.deviceRegistry) {
      return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
    }
    const publicKeyB64 = this.getE2EEPublicKey()
    if (!publicKeyB64) {
      return pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
    }

    const advertised = resolveAdvertisedPairingEndpoint(rawEndpoint, args.address)
    if (!advertised.ok) {
      return pairingUnavailable(advertised.reason, advertised.guidance)
    }
    const endpoint = advertised.endpoint
    const deviceName = args.name ?? `CLI ${new Date().toLocaleDateString()}`
    const scope = args.scope ?? 'runtime'
    let device: TokenDeviceEntry
    try {
      const reach = args.reach ?? 'network'
      const grants = args.grants ?? []
      const ttl = args.offerTtlMs
      const retire = args.retireUnexchangedTicket === true
      const followDirectAddress =
        process.platform === 'darwin' &&
        scope === 'mobile' &&
        reach === 'network' &&
        args.followDirectAddress === true &&
        canFollowMobileDirectAddress(endpoint)
      device = args.rotate
        ? this.deviceRegistry.rotatePendingDevice(
            deviceName,
            scope,
            reach,
            grants,
            ttl,
            retire,
            followDirectAddress
          )
        : this.deviceRegistry.getOrCreatePendingDevice(
            deviceName,
            scope,
            reach,
            grants,
            ttl,
            retire,
            followDirectAddress
          )
    } catch (error) {
      console.error('[runtime] Failed to persist pairing credential:', error)
      return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
    }
    const hostDescriptor = this.hostDescriptor
    const pairingUrl = encodePairingOffer({
      v: PAIRING_OFFER_VERSION,
      endpoint,
      deviceToken: device.token,
      publicKeyB64,
      pairedDeviceId: device.deviceId,
      scope,
      ...(device.followDirectAddress ? { followDirectAddress: true as const } : {}),
      // Why runtime scope only: mobile never pins it, and every byte densifies the phone's QR.
      ...(hostDescriptor && scope === 'runtime' ? { hostDescriptor } : {})
    })
    return {
      available: true,
      pairingUrl,
      endpoint,
      deviceId: device.deviceId,
      webClientUrl:
        this.webClientRoot && scope === 'runtime' ? createWebClientUrl(endpoint, pairingUrl) : null,
      offerExpiresAt: device.offerExpiresAt ?? null
    }
  }
}
