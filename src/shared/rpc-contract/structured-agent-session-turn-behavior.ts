// Methods additive to structured v1 and gated by `agent-session.turn-behavior.v1`: how a turn's
// changes behave, and the source of one of its two versions. Neither changes anything.

import { z } from 'zod'
import { sourceRelativePath } from '../plugins/source-snapshots'
import { BehaviorReviewStateSchema } from '../behavior-review/behavior-review'
import { Identifier, SessionId } from './structured-agent-session-identifiers'

export const AGENT_SESSION_TURN_BEHAVIOR_METHOD = 'agentSession.turnBehavior'
export const AGENT_SESSION_TURN_SOURCE_METHOD = 'agentSession.turnSource'

export const TURN_SOURCE_MAX_LINES = 200

const Tree = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
const TurnTrees = z.object({ fromTree: Tree, toTree: Tree })
export type TurnTrees = z.infer<typeof TurnTrees>

export const AgentSessionTurnBehaviorParams = z
  .object({
    sessionId: SessionId,
    turnId: Identifier('Invalid turn id'),
    /** The snapshots the client shows. Work never starts for a pair the turn no longer has. */
    pair: TurnTrees.strict().nullable(),
    /** Without this, a read only says what is already known. */
    start: z.boolean().default(false),
    /** With `start`, a failure the host still remembers is tried again. */
    retry: z.boolean().default(false)
  })
  .strict()

/** `pair` is the turn's own now, so a client can drop an answer that isn't about what it shows. */
export const AgentSessionTurnBehaviorResultSchema = z.object({
  version: z.literal(1),
  turnId: z.string(),
  pair: TurnTrees.nullable(),
  behavior: BehaviorReviewStateSchema
})
export type AgentSessionTurnBehaviorResult = z.infer<typeof AgentSessionTurnBehaviorResultSchema>

export const AgentSessionTurnSourceParams = z
  .object({
    sessionId: SessionId,
    turnId: Identifier('Invalid turn id'),
    pair: TurnTrees.strict(),
    side: z.enum(['before', 'after']),
    path: sourceRelativePath,
    line: z.number().int().positive(),
    endLine: z.number().int().positive()
  })
  .strict()
  .refine(({ line, endLine }) => endLine >= line, 'endLine must not come before line')
export type AgentSessionTurnSourceParams = z.infer<typeof AgentSessionTurnSourceParams>

export const AgentSessionTurnSourceResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), firstLine: z.number(), lines: z.array(z.string()) }),
  /** One reason for a missing, withheld or unreadable file, so asking never confirms one exists. */
  z.object({ ok: z.literal(false) })
])
export type AgentSessionTurnSourceResult = z.infer<typeof AgentSessionTurnSourceResultSchema>
