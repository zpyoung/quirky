import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import {
  isChatReviewPresentation,
  readChatReviewNotice,
  type ChatReviewNotice
} from '../../../shared/native-chat-review'
import type Database from '../../sqlite/sync-database'
import { parseJournalRow } from '../agent-session-journal/journal-row-schema'
import { readJournalSessionEpoch } from '../agent-session-journal/journal-row-table'

// Read here and not through an open journal, because a chat nobody opened has none.
const SELECT_REVIEW_ROWS = `SELECT row_json FROM journal_rows
WHERE session_id = ? AND epoch = ? AND (row_json LIKE '%"review-opened"%'
  OR row_json LIKE '%"review-checks-%' OR row_json LIKE '%"kind":"tombstone"%') ORDER BY seq`

/** What the stored chat says now about each review it opened, oldest first. */
export function storedReviewNotices(db: Database.Database, sessionId: string): ChatReviewNotice[] {
  const epoch = readJournalSessionEpoch(db, sessionId)
  if (epoch === null) {
    return []
  }
  const notices = new Map<string, ChatReviewNotice>()
  for (const { row_json } of db.prepare(SELECT_REVIEW_ROWS).all(sessionId, epoch)) {
    const read = parseJournalRow(String(row_json))
    if (!read.ok) {
      continue
    }
    const { row } = read
    if (row.kind === 'tombstone') {
      notices.delete(row.itemId)
    } else if (
      row.kind === 'item' &&
      row.body.kind === 'status' &&
      isChatReviewPresentation(row.body.presentation) &&
      isRootAgentJournalItem(row)
    ) {
      const notice = readChatReviewNotice(row.body)
      if (notice) {
        notices.set(row.itemId, notice)
      }
    }
  }
  return [...notices.values()]
}
