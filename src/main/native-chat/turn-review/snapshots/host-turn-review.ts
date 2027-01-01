import type { StructuredAgentSessionHostDeps } from '../../agent-session-wire/structured-agent-session-host-types'
import { deferredStructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { structuredAgentSessionConversationFence } from '../../agent-session-wire/structured-agent-session-provider-child'
import { markTurnCardsExpired, type ExpiredTurnCardsJournal } from './expired-turn-cards'
import { hostTurnWorkspace } from './host-turn-workspace'
import { TurnReviewRecorder, type TurnReviewRecorderDeps } from './turn-review-recorder'
import { TurnTreeRetention } from './turn-tree-retention'

/** What a host keeps about a chat besides its snapshots. */
export type HostTurnReviewChats = {
  /** The chat's journal while it is open; undefined otherwise. */
  openJournal: (sessionId: string) => ExpiredTurnCardsJournal | undefined
  forgetNotes: (sessionId: string) => void | Promise<void>
}

/** The recorder a host runs, its retained turns kept in the chat journal database. */
export function createHostTurnReview(
  deps: () => StructuredAgentSessionHostDeps,
  listActiveWriters: TurnReviewRecorderDeps['listActiveWriters'],
  chats: HostTurnReviewChats
): TurnReviewRecorder {
  const logger = deferredStructuredAgentSessionLogger(() => deps().logger)
  return new TurnReviewRecorder({
    provider: (sessionId) => deps().store.getRecord(sessionId)?.provider,
    workspace: (sessionId) => hostTurnWorkspace(deps(), sessionId),
    workspaceId: (sessionId) => deps().store.getRecord(sessionId)?.location.workspaceId,
    listActiveWriters,
    editorSavesDuring: (workspaceId, from, to) =>
      deps().editorSavesDuring?.(workspaceId, from, to) ?? [],
    retention: new TurnTreeRetention({
      database: () => deps().journalDatabase,
      chatExists: (sessionId) =>
        deps().store.getRecord(sessionId) !== null || deps().store.isSessionUnreadable(sessionId),
      forgetChatNotes: chats.forgetNotes,
      markCardsExpired: async (sessionId, turnIds) => {
        const journal = chats.openJournal(sessionId)
        if (journal) {
          const fence = structuredAgentSessionConversationFence(deps().store, sessionId)
          await markTurnCardsExpired(journal, fence, turnIds)
        }
      },
      logger
    }),
    logger,
    now: () => deps().now?.() ?? Date.now()
  })
}
