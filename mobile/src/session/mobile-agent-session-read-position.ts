import {
  AgentSessionMarkReadReplySchema,
  AgentSessionReadPositionReplySchema,
  type AgentSessionMarkReadReply,
  type AgentSessionReadPosition,
  type AgentSessionReadPositionReply
} from '../../../src/shared/agent-session-read-position'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

// The owner's last seen reply, kept by the host that owns the chat. Callers ask only a host whose
// support carries `readPosition`; an older host draws no unread line and is never written to.

const readPositionRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.readPosition',
    method: 'agentSession.readPosition',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-read-position', AgentSessionReadPositionReplySchema)
  })
)

const markReadWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.markRead',
    method: 'agentSession.markRead',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-mark-read', AgentSessionMarkReadReplySchema)
  })
)

const READ_POSITION_TIMEOUT_MS = 10_000

/** The host's saved place in this chat; rejects when the host could not be asked. */
export async function readMobileAgentSessionReadPosition(
  client: RpcClient,
  sessionId: string
): Promise<AgentSessionReadPositionReply> {
  const response = await readPositionRead.request(
    client,
    { sessionId },
    { timeoutMs: READ_POSITION_TIMEOUT_MS, budgetSpansConnect: true }
  )
  return readPositionRead.interpret(response) ?? { position: null }
}

/** Offers a later reply the owner has seen; resolves to the place the host now keeps. */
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
  return markReadWrite.interpret(response) ?? { position: null }
}
