// `agentSession.turnUndoPreview` and `agentSession.turnUndo`: take back what Pi's own edit tools did
// in one turn, on the host that owns the files.

import {
  AGENT_SESSION_TURN_UNDO_METHOD,
  AGENT_SESSION_TURN_UNDO_PREVIEW_METHOD,
  AgentSessionTurnUndoParams,
  AgentSessionTurnUndoPreviewParams
} from '../../../../shared/rpc-contract/structured-agent-session-turn-undo-params'
import { defineMethod } from '../core'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_TURN_UNDO_METHODS = [
  defineMethod({
    name: AGENT_SESSION_TURN_UNDO_PREVIEW_METHOD,
    permission: 'workspace',
    params: AgentSessionTurnUndoPreviewParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.turnUndo.preview(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_TURN_UNDO_METHOD,
    permission: 'workspace',
    params: AgentSessionTurnUndoParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.envelope.sessionId)
      return host.turnUndo.undo(structuredCallerFor(ctx), params)
    }
  })
]
