// Where the published queue puts an edited card against the body the edit would save, for an
// open edit and for a Save whose answer this client could not read.

import type { AgentJournalSubmission } from './agent-session-journal-types'
import type { AgentSessionQueuedMessage } from './agent-session-wire'
import { agentSessionSendBodyFingerprint } from './structured-agent-session-send-mutation'

/** `sent`: the card went out holding that body; `gone`: it left otherwise; `holds`: it holds that
 *  body now; `differs`: it holds another. An unloaded queue (`null`) says nothing. */
export type QueuedEditStanding = 'sent' | 'gone' | 'holds' | 'differs'

export function queuedEditStanding(
  view: {
    messages: readonly AgentSessionQueuedMessage[] | null
    cards: readonly { messageId: string }[]
    submissions: readonly AgentJournalSubmission[]
  },
  sessionId: string,
  messageId: string,
  /** The fingerprint of the body the edit would save; null when it saves none. */
  desired: string | null
): QueuedEditStanding | null {
  if (view.messages === null) {
    return null
  }
  const listed = view.messages.find((entry) => entry.messageId === messageId)
  if (!listed || !queuedCardOnScreen(view.cards, messageId)) {
    const sent = view.submissions.some(
      (entry) => entry.queuedMessageId === messageId && entry.payloadFingerprint === desired
    )
    return desired !== null && sent ? 'sent' : 'gone'
  }
  return agentSessionSendBodyFingerprint(sessionId, listed.body) === desired ? 'holds' : 'differs'
}

export function queuedCardOnScreen(
  cards: readonly { messageId: string }[],
  messageId: string
): boolean {
  return cards.some((card) => card.messageId === messageId)
}
