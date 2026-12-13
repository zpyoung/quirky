import type { AvatarRpcPort } from '../avatar/avatar-rpc-port'
import { isAvatarNotFoundError } from '../avatar/avatar-rpc-port'
import type { BotAssignmentWorkerLink } from './bot-assignment-store'

/**
 * Stops a worker an assignment retired, on the host that runs it, through the same
 * `agentSession.cancel` the avatar's interrupt uses. A session already gone counts as stopped. A
 * terminal worker has no session to cancel, so it stays listed for you to stop.
 */
export async function stopAssignmentWorker(
  rpc: AvatarRpcPort,
  link: BotAssignmentWorkerLink
): Promise<boolean> {
  if (link.sessionId === null) {
    return false
  }
  try {
    await rpc.call(link.hostId, 'agentSession.cancel', { sessionId: link.sessionId })
    return true
  } catch (error) {
    return isAvatarNotFoundError(error)
  }
}
