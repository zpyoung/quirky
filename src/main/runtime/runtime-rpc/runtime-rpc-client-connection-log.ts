import type { AuthenticatedMobileSocket } from '../rpc/mobile-socket-wiring'

type LoggedSocket = Pick<AuthenticatedMobileSocket, 'connectionId' | 'device' | 'transport'>

/** Who connected, without credentials: a phone's clientId can be its bearer token, so it is never logged. */
export function describeClientConnection(socket: LoggedSocket): Record<string, string> {
  return {
    deviceId: socket.device.deviceId,
    scope: socket.device.scope,
    transport: socket.transport.transport,
    connectionId: socket.connectionId
  }
}

/** One line per authenticated socket, so a host's log shows which client was attached when. */
export function logClientConnection(
  event: 'connected' | 'disconnected',
  socket: LoggedSocket
): void {
  console.info(`[runtime-rpc] client ${event}`, describeClientConnection(socket))
}
