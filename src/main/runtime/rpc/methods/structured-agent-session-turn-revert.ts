// `agentSession.turnRevert`: take chosen changes of one turn back out of the files, on the host
// that owns them. Desktop only: it is not on the mobile allowlist.

import {
  AGENT_SESSION_TURN_REVERT_METHOD,
  AgentSessionTurnRevertParams
} from '../../../../shared/rpc-contract/structured-agent-session-turn-revert-params'
import { defineMethod } from '../core'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_TURN_REVERT_METHODS = [
  defineMethod({
    name: AGENT_SESSION_TURN_REVERT_METHOD,
    permission: 'workspace',
    params: AgentSessionTurnRevertParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.envelope.sessionId)
      return host.turnRevert(structuredCallerFor(ctx), params)
    }
  })
]
