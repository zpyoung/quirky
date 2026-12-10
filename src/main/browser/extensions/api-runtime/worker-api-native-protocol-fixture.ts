import type { Session } from 'electron'
import { EXTENSION_WORKER_CALL } from './worker-protocol'

export function captureNativeWorkerProtocol(session: Session) {
  const protocolStatuses: number[] = []
  const successfulInitiators = new Set<unknown>()
  const handleProtocol = session.protocol.handle.bind(session.protocol)
  session.protocol.handle = (scheme, handler) =>
    handleProtocol(scheme, async (request) => {
      const response = await handler(request)
      protocolStatuses.push(response.status)
      if (request.url === EXTENSION_WORKER_CALL && response.ok) {
        successfulInitiators.add('initiatorOrigin' in request ? request.initiatorOrigin : null)
      }
      return response
    })
  return { protocolStatuses, successfulInitiators }
}
