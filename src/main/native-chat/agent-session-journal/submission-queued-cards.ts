import type { AgentJournalSubmission } from '../../../shared/agent-session-journal-types'
import type { QueuedMessageRow } from './queued-message-table'

/** The ids of the queued cards a submission took; none for a message sent directly. */
export function submissionQueuedCardIds(
  queuedMessages: { list(): readonly Pick<QueuedMessageRow, 'messageId' | 'consumedAs'>[] },
  submission: Pick<AgentJournalSubmission, 'clientMessageId' | 'queuedMessageId'>
): string[] {
  const { clientMessageId, queuedMessageId } = submission
  // a Send all's submission names only its first card, so the rest are found by what took them
  const cards = queuedMessages.list().filter((card) => card.consumedAs === clientMessageId)
  return [
    ...new Set([
      ...(queuedMessageId === undefined ? [] : [queuedMessageId]),
      ...cards.map((card) => card.messageId)
    ])
  ]
}
