import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type {
  BehaviorPassage,
  BehaviorReviewState
} from '../../../shared/behavior-review/behavior-review'
import type { BehaviorReviewAsk } from '../../../shared/behavior-review/follow-behavior-review'
import {
  SOURCE_EXCERPT_MAX_LINES,
  SourceExcerptSchema
} from '../../../shared/behavior-review/source-excerpt'
import {
  AGENT_SESSION_TURN_BEHAVIOR_METHOD,
  AGENT_SESSION_TURN_SOURCE_METHOD,
  AgentSessionTurnBehaviorResultSchema,
  type TurnTrees
} from '../../../shared/rpc-contract/structured-agent-session-turn-behavior'
import { callStructuredAgentSession } from './structured-agent-session-client'

/** The turn a client shows and the snapshots its card names; `pair` is null without snapshots. */
export type ShownTurn = {
  target: RuntimeClientTarget
  sessionId: string
  turnId: string
  pair: TurnTrees | null
}

/**
 * How a turn's changes behave, or null when the answer isn't about the turn and pair on screen.
 * Call only against a host advertising `AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY`. It rejects
 * when the host can't be reached.
 */
export async function readTurnBehavior(
  { target, sessionId, turnId, pair }: ShownTurn,
  ask: BehaviorReviewAsk
): Promise<BehaviorReviewState | null> {
  const reply = AgentSessionTurnBehaviorResultSchema.safeParse(
    await callStructuredAgentSession<unknown>(target, AGENT_SESSION_TURN_BEHAVIOR_METHOD, {
      sessionId,
      turnId,
      pair,
      ...ask
    })
  )
  if (!reply.success) {
    return { state: 'unavailable', reason: 'failed' }
  }
  const { pair: answered, behavior } = reply.data
  return reply.data.turnId === turnId &&
    answered?.fromTree === pair?.fromTree &&
    answered?.toTree === pair?.toTree
    ? behavior
    : null
}

/** Lines of a file as the turn found or left it; null when the host can't show them. */
export async function readTurnSource(
  { target, sessionId, turnId, pair }: ShownTurn,
  { side, path, line, endLine }: BehaviorPassage
): Promise<{ firstLine: number; lines: string[] } | null> {
  if (pair === null) {
    return null
  }
  const reply = SourceExcerptSchema.safeParse(
    await callStructuredAgentSession<unknown>(target, AGENT_SESSION_TURN_SOURCE_METHOD, {
      sessionId,
      turnId,
      pair,
      side,
      path,
      line,
      endLine: Math.min(endLine, line + SOURCE_EXCERPT_MAX_LINES - 1)
    })
  )
  return reply.data?.ok ? { firstLine: reply.data.firstLine, lines: reply.data.lines } : null
}
