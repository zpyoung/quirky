import { NETWORK_EXPOSURE_FAILED_GUIDANCE } from '../network-exposure-guidance'
import { createOwnerPairingOffer } from '../pairing-offer-requests'
import { resolveAdvertisedPairingEndpoint } from '../pairing-endpoint'
import type { PairingOffersRpcContext } from '../rpc/core'
import { RuntimeRpcPairing } from './runtime-rpc-pairing'
import { pairingUnavailable, type RuntimePairingOffer } from './runtime-rpc-pairing-types'

export class RuntimeRpcMobilePairing extends RuntimeRpcPairing {
  protected override ownerPairingOffers(): PairingOffersRpcContext {
    return {
      create: async (params) => {
        const offer = await createOwnerPairingOffer(this, params)
        if (offer.available) {
          // Why: a link minted outside the desktop UI (`quirky pair`) is announced so the owner can revoke it.
          this.emitDesktopPairingNotification({
            kind: 'cli-offer-created',
            deviceId: offer.deviceId,
            scope: offer.scope,
            createdAt: Date.now()
          })
        }
        return offer
      }
    }
  }

  async createMobilePairingOffer(args: {
    address?: string | null
    followDirectAddress?: boolean
    name?: string
    rotate?: boolean
    offerTtlMs?: number
    retireUnexchangedTicket?: boolean
  }): Promise<RuntimePairingOffer> {
    const listener = this.getWebSocketEndpoint()
    if (listener === null) {
      return this.createPairingOffer({ ...args, scope: 'mobile' })
    }
    const advertised = resolveAdvertisedPairingEndpoint(listener, args.address)
    if (!advertised.ok) {
      return pairingUnavailable(advertised.reason, advertised.guidance)
    }
    // Why: STA-2370 — creating a mobile pairing offer is the user's explicit opt-in to LAN reach, so
    // widen the loopback listener before advertising its LAN endpoint in the QR. If the widen fails the
    // listener stays on loopback, so report unavailable rather than advertise a dead LAN endpoint.
    try {
      await this.ensureNetworkExposure()
    } catch (error) {
      console.error(
        '[runtime] Network exposure failed while creating a mobile pairing offer:',
        error
      )
      return pairingUnavailable('network_exposure_failed', NETWORK_EXPOSURE_FAILED_GUIDANCE)
    }
    return this.createPairingOffer({ ...args, scope: 'mobile' })
  }
}
