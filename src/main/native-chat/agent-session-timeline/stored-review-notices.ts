import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { readChatReviewNotice, type ChatReviewNotice } from '../../../shared/native-chat-review'
import type Database from '../../sqlite/sync-database'
import { storedJournalItems } from '../agent-session-journal/stored-journal-items'

/** What the stored chat says now about each review it opened, oldest first. */
export function storedReviewNotices(db: Database.Database, sessionId: string): ChatReviewNotice[] {
  return storedJournalItems(db, sessionId, ['"review-opened"', '"review-checks-']).flatMap(
    (item) =>
      item.body.kind === 'status' && isRootAgentJournalItem(item)
        ? (readChatReviewNotice(item.body) ?? [])
        : []
  )
}
