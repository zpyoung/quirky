import { canFollowMobileDirectAddress } from '../../../shared/mobile-direct-address'
import { isVirtualBridgeInterface } from '../../../shared/pairing-address-auto-selection'
import { getPairingNetworkInterfaces } from '../pairing-network-interfaces'
import { formatWsEndpoint, WS_BIND_HOST_ALL_INTERFACES } from './runtime-rpc-pairing-types'

export async function readMobileDirectAddresses(
  bindHost: string | null,
  port: number
): Promise<string[] | undefined> {
  if (process.platform !== 'darwin' || bindHost !== WS_BIND_HOST_ALL_INTERFACES) {
    return undefined
  }
  const interfaces = await getPairingNetworkInterfaces(bindHost)
  const endpoints = new Set<string>()
  for (const { address, name, hasDefaultRoute } of interfaces) {
    if (!isVirtualBridgeInterface(name, hasDefaultRoute)) {
      const endpoint = formatWsEndpoint(address, port)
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
