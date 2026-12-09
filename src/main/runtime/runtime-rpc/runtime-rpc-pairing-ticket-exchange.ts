import type {
  ExchangePairingTicketParams,
  ExchangePairingTicketResult
} from '../../../shared/pairing-ticket-exchange-contract'
import type { DeviceRegistry } from '../device-registry'
import type { AuthenticatedMobileSocket } from '../rpc/mobile-socket-wiring'

/** Only a socket that signed in with the pairing token itself may propose its replacement. */
export function exchangeSocketPairingTicket(
  registry: DeviceRegistry,
  socket: AuthenticatedMobileSocket,
  params: ExchangePairingTicketParams
): ExchangePairingTicketResult {
  const presentedToken = socket.device.deviceToken
  if (presentedToken === undefined || !registry.resolveAuthenticatedPrincipal(socket.device)) {
    throw new Error('unauthorized')
  }
  registry.exchangePairingTicket(socket.device.deviceId, presentedToken, params.deviceToken)
  return { deviceId: socket.device.deviceId }
}
