// A chat's pinned context, on the host that owns the chat. Desktop only: a phone reads the row the
// host writes into the chat.

import {
  AGENT_SESSION_CONTEXT_CHANGE_METHOD,
  AGENT_SESSION_CONTEXT_METHOD,
  AgentSessionContextChangeParams,
  AgentSessionContextParams
} from '../../../../shared/rpc-contract/structured-agent-session-context-params'
import { defineMethod, type RpcContext } from '../core'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

/** Agents and scripts come through the public CLI, which names its caller; Quirky's windows don't. */
function calledBy({ publicCaller }: RpcContext): { person: boolean } {
  return { person: publicCaller === undefined }
}

export const STRUCTURED_AGENT_SESSION_CONTEXT_METHODS = [
  defineMethod({
    name: AGENT_SESSION_CONTEXT_METHOD,
    permission: 'workspace',
    params: AgentSessionContextParams,
    handler: async ({ sessionId }, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      return host.chatContext.read(sessionId, calledBy(ctx))
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CONTEXT_CHANGE_METHOD,
    permission: 'workspace',
    params: AgentSessionContextChangeParams,
    handler: async ({ sessionId, change }, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      return host.chatContext.change(sessionId, change, calledBy(ctx))
    }
  })
] as const
