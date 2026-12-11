import { z } from 'zod'
import type { AgentJournalTurnScope } from '../../../shared/agent-session-journal-types'
import { chatReviewLink, type ChatReviewLink } from '../../../shared/native-chat-review'
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from './journal-host-database'

export const CHAT_REVIEW_HEAD = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u

export type ChatReviewWatchOrigin = {
  sessionId: string
  epoch: string
  toolItemId: string
  turnScope: AgentJournalTurnScope
}

export type PendingChatReviewWatch = ChatReviewWatchOrigin & {
  review: Extract<ChatReviewLink, { provider: 'github' }>
  head: string
  deadline: number
}

const watchRow = z.object({
  session_id: z.string().min(1),
  epoch: z.string().min(1),
  tool_item_id: z.string().min(1),
  turn_kind: z.string().min(1),
  turn_item_id: z.string().min(1).nullable(),
  review_url: z.string().min(1),
  head: z.string().regex(CHAT_REVIEW_HEAD),
  deadline: z.number().int()
})

export function ensureChatReviewWatchTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS journal_chat_review_watches (
    session_id TEXT NOT NULL REFERENCES journal_sessions(session_id) ON DELETE CASCADE,
    epoch TEXT NOT NULL,
    tool_item_id TEXT NOT NULL,
    turn_kind TEXT NOT NULL,
    turn_item_id TEXT,
    review_url TEXT NOT NULL,
    head TEXT NOT NULL,
    deadline INTEGER NOT NULL,
    PRIMARY KEY (session_id, epoch, review_url, head)
  )`)
}

export class ChatReviewWatchStore {
  constructor(private readonly database: JournalHostDatabase) {}

  load(now: number): PendingChatReviewWatch[] {
    const db = this.database.db
    db.prepare(`DELETE FROM journal_chat_review_watches
      WHERE deadline <= ? OR NOT EXISTS (
        SELECT 1 FROM journal_sessions AS live
        WHERE live.session_id = journal_chat_review_watches.session_id
          AND live.epoch = journal_chat_review_watches.epoch
      )`).run(now)
    return db
      .prepare('SELECT * FROM journal_chat_review_watches ORDER BY deadline')
      .all()
      .flatMap((row) => {
        const parsed = watchRow.safeParse(row)
        if (!parsed.success) {
          return []
        }
        const data = parsed.data
        const review = chatReviewLink(data.review_url)
        if (review?.provider !== 'github') {
          return []
        }
        const turnScope: AgentJournalTurnScope | null =
          data.turn_kind === 'thread'
            ? { kind: 'thread' }
            : data.turn_kind === 'turn' && data.turn_item_id
              ? { kind: 'turn', turnItemId: data.turn_item_id }
              : null
        if (!turnScope) {
          return []
        }
        return [
          {
            sessionId: data.session_id,
            epoch: data.epoch,
            toolItemId: data.tool_item_id,
            turnScope,
            review,
            head: data.head,
            deadline: data.deadline
          }
        ]
      })
  }

  save({
    sessionId,
    epoch,
    toolItemId,
    turnScope,
    review,
    head,
    deadline
  }: PendingChatReviewWatch): boolean {
    return (
      this.database.db
        .prepare(`INSERT OR IGNORE INTO journal_chat_review_watches (
      session_id, epoch, tool_item_id, turn_kind, turn_item_id, review_url, head, deadline
    ) SELECT session_id, epoch, ?, ?, ?, ?, ?, ? FROM journal_sessions
      WHERE session_id = ? AND epoch = ?`)
        .run(
          toolItemId,
          turnScope.kind,
          turnScope.kind === 'turn' ? turnScope.turnItemId : null,
          review.url,
          head,
          deadline,
          sessionId,
          epoch
        ).changes === 1
    )
  }

  remove({ sessionId, epoch, review, head }: PendingChatReviewWatch): void {
    this.database.db
      .prepare(`DELETE FROM journal_chat_review_watches
      WHERE session_id = ? AND epoch = ? AND review_url = ? AND head = ?`)
      .run(sessionId, epoch, review.url, head)
  }
}
