import { canFollowMobileDirectAddress } from '../../../shared/mobile-direct-address'
import { isVirtualBridgeInterface } from '../../../shared/pairing-address-auto-selection'
import { getPairingNetworkInterfaces } from '../pairing-network-interfaces'
import { formatWsEndpoint, WS_BIND_HOST_ALL_INTERFACES } from './runtime-rpc-pairing-types'

export async function readMobileDirectAddresses(
  listenerEndpoint: string | null
): Promise<string[] | undefined> {
  if (process.platform !== 'darwin' || !listenerEndpoint) {
    return undefined
  }
  const listener = new URL(listenerEndpoint)
  if (listener.hostname !== WS_BIND_HOST_ALL_INTERFACES || !listener.port) {
    return undefined
  }
  const interfaces = await getPairingNetworkInterfaces(listener.hostname)
  const endpoints = new Set<string>()
  for (const { address, name, hasDefaultRoute } of interfaces) {
    if (!isVirtualBridgeInterface(name, hasDefaultRoute)) {
      const endpoint = formatWsEndpoint(address, Number(listener.port))
      if (canFollowMobileDirectAddress(endpoint)) {
        endpoints.add(endpoint)
      }
    }
    if (endpoints.size === 8) {
      break
    }
  }
  return [...endpoints]
}
