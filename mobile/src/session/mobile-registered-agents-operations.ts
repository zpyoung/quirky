// Apart from the session reads: the host route's layout reads this one, and takes nothing else.

import {
  AGENT_SESSION_AGENTS_METHOD,
  decodeAgentSessionAgentsResult,
  type AgentSessionRegisteredAgent
} from '../../../src/shared/agent-session-registered-agents'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import type { RpcCompatibleReader } from '../transport/rpc-operation-contract'

const registeredAgentsReader: RpcCompatibleReader<
  unknown,
  'registered-agents',
  AgentSessionRegisteredAgent[] | null
> = (raw) => ({
  compatible: true,
  variant: 'registered-agents',
  value: decodeAgentSessionAgentsResult(raw),
  salvage: { droppedPaths: [], droppedCount: 0 }
})

/**
 * The structured agents a host registered, which are the engines a chat can run on there. A refused
 * or unreadable reply is "not learned", and the New tab list falls back to the engines every build
 * ships rather than naming none.
 */
export const registeredAgentsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session.registered-agents',
    method: AGENT_SESSION_AGENTS_METHOD,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: registeredAgentsReader
  })
)
