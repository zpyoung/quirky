import {
  AgentSessionMarkReadReplySchema,
  AgentSessionReadPositionReplySchema,
  type AgentSessionMarkReadReply,
  type AgentSessionReadPosition,
  type AgentSessionReadPositionReply
} from '../../../src/shared/agent-session-read-position'
import type { RpcClient } from '../transport/rpc-client'
import { RpcIncompatibleReplyError } from '../transport/rpc-incompatible-reply-error'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcResponse } from '../transport/types'

// The owner's last seen reply, kept by the host that owns the chat. Callers ask only a host whose
// support carries `readPosition`; an older host draws no unread line and is never written to.

const readPositionRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.readPosition',
    method: 'agentSession.readPosition',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-read-position', AgentSessionReadPositionReplySchema)
  })
)

const markReadWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.markRead',
    method: 'agentSession.markRead',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-mark-read', AgentSessionMarkReadReplySchema)
  })
)

const READ_POSITION_TIMEOUT_MS = 10_000

/** A reply the host gave but this client cannot read keeps no place, as on desktop; a refusal
 *  throws, so it is never taken for "nothing saved". */
function interpretOrNoPosition<Reply>(
  interpret: (response: RpcResponse) => Reply,
  response: RpcResponse
): Reply | { position: null } {
  try {
    return interpret(response)
  } catch (error) {
    if (error instanceof RpcIncompatibleReplyError) {
      return { position: null }
    }
    throw error
  }
}

/** The host's saved place in this chat; rejects when the host could not be asked or refused. */
export async function readMobileAgentSessionReadPosition(
  client: RpcClient,
  sessionId: string
): Promise<AgentSessionReadPositionReply> {
  const response = await readPositionRead.request(
    client,
    { sessionId },
    { timeoutMs: READ_POSITION_TIMEOUT_MS, budgetSpansConnect: true }
  )
  return interpretOrNoPosition(readPositionRead.interpret, response)
}

/** Offers a later reply the owner has seen; resolves to the place the host now keeps, and
 *  rejects when the host could not be asked or refused, so the caller keeps it to retry. */
export async function markMobileAgentSessionRead(
  client: RpcClient,
  sessionId: string,
  position: AgentSessionReadPosition
): Promise<AgentSessionMarkReadReply> {
  const response = await markReadWrite.request(
    client,
    { sessionId, position },
    { timeoutMs: READ_POSITION_TIMEOUT_MS, budgetSpansConnect: true }
  )
  return interpretOrNoPosition(markReadWrite.interpret, response)
}
