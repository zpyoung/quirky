// `agentSession.turnRevert`: remove chosen changes of one turn from the workspace. Its own file
// because the shared `agentSession.*` params file is near the line limit.

import { z } from 'zod'
import { TURN_REVERT_MAX_TARGETS, TurnRevertTargetSchema } from '../turn-changes-review'
import { Identifier, MutationEnvelope } from './structured-agent-session-params'

export const AGENT_SESSION_TURN_REVERT_METHOD = 'agentSession.turnRevert' as const

export const AgentSessionTurnRevertParams = z
  .object({
    envelope: MutationEnvelope,
    turnId: Identifier('Invalid turn id'),
    targets: z.array(TurnRevertTargetSchema).min(1).max(TURN_REVERT_MAX_TARGETS)
  })
  .strict()
export type AgentSessionTurnRevertParams = z.infer<typeof AgentSessionTurnRevertParams>
