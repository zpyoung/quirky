// `agentSession.readPosition` and `agentSession.markRead`: the owner's last seen reply in a chat,
// kept by the host that owns it so every client draws the unread line in the same place.
//
// Additive and negotiated: a client calls either only once the host advertises
// `agent-session.read-position.v1`. Both open a stored chat at rest; neither starts an agent, and
// neither touches attention acknowledgement.

import type {
  AgentSessionMarkReadReply,
  AgentSessionReadPositionReply
} from '../../../../shared/agent-session-read-position'
import { defineMethod } from '../core'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'
import { MarkReadParams, ReadPositionParams } from './structured-agent-session-schemas'

export const STRUCTURED_AGENT_SESSION_READ_POSITION_METHODS = [
  defineMethod({
    name: 'agentSession.readPosition',
    permission: 'workspace',
    params: ReadPositionParams,
    handler: async (params, ctx): Promise<AgentSessionReadPositionReply> =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).readPosition(params.sessionId)
  }),
  defineMethod({
    name: 'agentSession.markRead',
    permission: 'workspace',
    params: MarkReadParams,
    handler: async (params, ctx): Promise<AgentSessionMarkReadReply> =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).markRead(
        params.sessionId,
        params.position
      )
  })
]
