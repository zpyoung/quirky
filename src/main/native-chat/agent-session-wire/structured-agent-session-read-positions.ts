import {
  firstAgentSessionReplyAfter,
  liveAgentSessionReadPosition,
  verifiedAgentSessionReadPosition,
  type AgentSessionMarkReadReply,
  type AgentSessionReadPositionJournal,
  type AgentSessionReadPosition,
  type AgentSessionReadPositionReply
} from '../../../shared/agent-session-read-position'
import type { AgentJournalSnapshot } from '../../../shared/agent-session-journal-types'
import {
  AGENT_SESSION_READ_POSITION_OWNER,
  type AgentSessionReadPositionStore
} from '../agent-session-journal/agent-session-read-position-table'

/** A chat's journal as read positions use it: the whole snapshot to place the unread line, and a
 *  keyed item lookup so each mark-read checks one reply. */
export type StructuredAgentSessionReadPositionJournal = AgentSessionReadPositionJournal & {
  snapshot: () => Pick<AgentJournalSnapshot, 'cursor' | 'items'>
}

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
  journal: (sessionId: string) => Promise<StructuredAgentSessionReadPositionJournal>
  owner?: string
}): StructuredAgentSessionReadPositions {
  const owner = deps.owner ?? AGENT_SESSION_READ_POSITION_OWNER
  return {
    read: async (sessionId) => {
      const snapshot = (await deps.journal(sessionId)).snapshot()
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
      const journal = await deps.journal(sessionId)
      const live = journal.epoch
      const verified = verifiedAgentSessionReadPosition(journal, candidate)
      const stored = verified
        ? deps.store.advance(owner, sessionId, verified)
        : deps.store.read(owner, sessionId)
      return { position: liveAgentSessionReadPosition(stored, live) }
    }
  }
}
