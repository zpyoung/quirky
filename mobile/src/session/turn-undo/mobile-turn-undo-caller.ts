import { turnUndoCaller, type TurnUndoCaller } from '../../../../src/shared/turn-undo-caller'
import type { RpcClient } from '../../transport/rpc-client'
import {
  callAgentSession,
  STRUCTURED_SEND_TIMEOUT_MS
} from '../mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../structured-session-operation-id'

/** Undoes Pi's edits on the paired computer. It never waits for a connection: files change by a
 *  press, not by a reconnect. */
export function mobileTurnUndoCaller(
  client: RpcClient,
  sessionId: string,
  fence: number
): TurnUndoCaller {
  return turnUndoCaller(
    {
      call: (method, params) =>
        callAgentSession<unknown>(client, method, params, STRUCTURED_SEND_TIMEOUT_MS, {
          failWhenDisconnected: true
        }),
      readFence: () => Promise.resolve(fence),
      newOperationId: () => structuredSessionOperationId()
    },
    sessionId
  )
}
