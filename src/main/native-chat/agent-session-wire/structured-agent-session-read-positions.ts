import {
  firstAgentSessionReplyAfter,
  liveAgentSessionReadPosition,
  verifiedAgentSessionReadPosition,
  type AgentSessionMarkReadReply,
  type AgentSessionReadPosition,
  type AgentSessionReadPositionReply
} from '../../../shared/agent-session-read-position'
import type { AgentJournalSnapshot } from '../../../shared/agent-session-journal-types'
import {
  AGENT_SESSION_READ_POSITION_OWNER,
  type AgentSessionReadPositionStore
} from '../agent-session-journal/agent-session-read-position-table'

export type StructuredAgentSessionReadPositions = {
  read(sessionId: string): Promise<AgentSessionReadPositionReply>
  markRead(
    sessionId: string,
    candidate: AgentSessionReadPosition
  ): Promise<AgentSessionMarkReadReply>
}

/**
 * The owner's place in each chat. Reads and writes open a stored chat's journal at rest, so no
 * agent starts. A position from a replaced epoch reads as none; a candidate the live journal does
 * not place as a root reply, or one older than what is stored, leaves the stored place unchanged.
 */
export function createStructuredAgentSessionReadPositions(deps: {
  store: AgentSessionReadPositionStore
  snapshot: (sessionId: string) => Promise<Pick<AgentJournalSnapshot, 'cursor' | 'items'>>
  owner?: string
}): StructuredAgentSessionReadPositions {
  const owner = deps.owner ?? AGENT_SESSION_READ_POSITION_OWNER
  return {
    read: async (sessionId) => {
      const snapshot = await deps.snapshot(sessionId)
      const position = liveAgentSessionReadPosition(
        deps.store.read(owner, sessionId),
        snapshot.cursor.epoch
      )
      return position
        ? {
            position,
            firstUnreadReplyItemId: firstAgentSessionReplyAfter(snapshot.items, position.position)
          }
        : { position: null }
    },
    markRead: async (sessionId, candidate) => {
      const snapshot = await deps.snapshot(sessionId)
      const live = snapshot.cursor.epoch
      const verified = verifiedAgentSessionReadPosition(snapshot, candidate)
      const stored = verified
        ? deps.store.advance(owner, sessionId, verified)
        : deps.store.read(owner, sessionId)
      return { position: liveAgentSessionReadPosition(stored, live) }
    }
  }
}
