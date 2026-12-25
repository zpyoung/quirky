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
    /** Host-only: what withdrew the card. Null when the agent proved to have its message already. */
    settledByOp?: string | null
    /** A waiting card whose hand-off failed, as the host keeps it and as it is published. */
    holdReason?: string | null
    paused?: true
  }[]
}

function submissionDelivery(
  submission: AgentJournalSubmission,
  cardIsGone: boolean
): ViewReplyDelivery {
  switch (submission.dispatchState) {
    case 'accepted':
      return 'sent'
    case 'rejected':
      // refused with a card to send again, and that card is gone: the person deleted it
      return cardIsGone && (submission.keptAsQueuedMessageId ?? submission.queuedMessageId)
        ? 'canceled'
        : 'failed'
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
    return card.settledByOp === null ? 'sent' : 'canceled'
  }
  const carriedBy = card?.consumedAs
  const submission = submissions.findLast(
    (each) =>
      each.queuedMessageId === messageId || each.clientMessageId === (carriedBy ?? messageId)
  )
  return submission && submissionDelivery(submission, card === undefined)
}
