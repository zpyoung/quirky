// `agentSession.turnUndoPreview` and `agentSession.turnUndo`: take back what Pi's own edit tools did in
// one turn. The host works out the change; a client only names the preview it was shown.

import { z } from 'zod'
import { TURN_REVERT_MAX_PATH_LENGTH, TURN_REVERT_MAX_TARGETS } from '../turn-changes-review'
import { Identifier, MutationEnvelope } from './structured-agent-session-params'

export const AGENT_SESSION_TURN_UNDO_PREVIEW_METHOD = 'agentSession.turnUndoPreview' as const
export const AGENT_SESSION_TURN_UNDO_METHOD = 'agentSession.turnUndo' as const

export const AgentSessionTurnUndoPreviewParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    turnId: Identifier('Invalid turn id'),
    /** Only these files; every file Pi edited when left out. */
    paths: z
      .array(z.string().min(1).max(TURN_REVERT_MAX_PATH_LENGTH))
      .min(1)
      .max(TURN_REVERT_MAX_TARGETS)
      .optional()
  })
  .strict()
export type AgentSessionTurnUndoPreviewParams = z.infer<typeof AgentSessionTurnUndoPreviewParams>

export const AgentSessionTurnUndoParams = z
  .object({
    envelope: MutationEnvelope,
    turnId: Identifier('Invalid turn id'),
    previewId: Identifier('Invalid preview id')
  })
  .strict()
export type AgentSessionTurnUndoParams = z.infer<typeof AgentSessionTurnUndoParams>
