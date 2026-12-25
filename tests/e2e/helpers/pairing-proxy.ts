// Puts a link that can be cut between a host and the client that pairs with it.
import { decodePairingOffer, encodePairingOffer } from '../../../src/shared/pairing'
import { startFreezableTcpProxy, type FreezableTcpProxy } from './freezable-tcp-proxy'
import type { RuntimeDesktopPairingOffer } from './paired-electron-client'

export async function offerThroughProxy(
  direct: RuntimeDesktopPairingOffer
): Promise<{ offer: RuntimeDesktopPairingOffer; proxy: FreezableTcpProxy }> {
  const decoded = decodePairingOffer(direct.pairingUrl)
  if (!('endpoint' in decoded)) {
    throw new Error('expected a direct pairing offer')
  }
  const endpoint = new URL(decoded.endpoint)
  const proxy = await startFreezableTcpProxy(endpoint.hostname, Number(endpoint.port))
  endpoint.port = String(proxy.port)
  const pairingUrl = encodePairingOffer({ ...decoded, endpoint: endpoint.toString() })
  return { offer: { pairingUrl }, proxy }
}
