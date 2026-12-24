import type { AgentJournalSubmission } from '../agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '../agent-session-queued-submission'
import type { ViewReplyDelivery } from './view-interaction-types'

/** What a reader of the chat holds about its messages: a subscriber's published cards, or the
 *  host's own, which also keep the ones already handed off or deleted. */
export type ViewReplyDeliverySource = {
  submissions: readonly AgentJournalSubmission[]
  cards: readonly {
    messageId: string
    state: 'waiting' | 'returned' | 'dispatched' | 'withdrawn'
    /** The submission that carried the card, which may carry others with it. */
    consumedAs?: string | null
    /** A waiting card whose hand-off failed, as the host keeps it and as it is published. */
    holdReason?: string | null
    paused?: true
  }[]
}

function submissionDelivery(submission: AgentJournalSubmission): ViewReplyDelivery {
  switch (submission.dispatchState) {
    case 'accepted':
      return 'sent'
    case 'rejected':
      // the card it was kept as is gone, so the person deleted it
      return submission.keptAsQueuedMessageId === undefined ? 'failed' : 'canceled'
    case 'unknown':
      return 'unconfirmed'
    default:
      return isQueuedAgentJournalSubmission(submission) ? 'queued' : 'sending'
  }
}

/** Where the message `messageId` of an accepted answer stands. A card comes first: a refused
 *  hand-off, or a send a restart kept, leaves a rejected submission behind it. Undefined when
 *  nothing names the message any more, as after a rewind. */
export function viewReplyDelivery(
  messageId: string,
  { submissions, cards }: ViewReplyDeliverySource
): ViewReplyDelivery | undefined {
  const card = cards.find((each) => each.messageId === messageId)
  if (card?.state === 'waiting') {
    return card.paused || card.holdReason ? 'failed' : 'queued'
  }
  if (card?.state === 'returned') {
    return 'failed'
  }
  if (card?.state === 'withdrawn') {
    return 'canceled'
  }
  const carriedBy = card?.consumedAs
  const submission = submissions.findLast(
    (each) =>
      each.queuedMessageId === messageId || each.clientMessageId === (carriedBy ?? messageId)
  )
  return submission && submissionDelivery(submission)
}
