// The note a chat owes its agent about files changed behind its back, put ahead of the next
// conversational send for the adapter only. The journal keeps the person's words.

import type { AgentJournalMessageItem } from '../../../../shared/agent-session-journal-types'
import type { OweCarriedContextAgain } from '../../agent-session-wire/structured-agent-session-carried-context'
import { isConversationalHandoffSend } from '../../harness-switch/harness-switch-handoff-delivery'

export type AttachedFileChangeNote = {
  /** What the adapter is handed in place of `body`. */
  body: AgentJournalMessageItem
  /** Records the note as delivered; for a dispatch the adapter took. */
  markSent: () => Promise<OweCarriedContextAgain | void>
}

/** Null when the chat owes no note. `body` may already carry other context ahead of the words. */
export type AttachFileChangeNote = (
  sessionId: string,
  body: AgentJournalMessageItem
) => AttachedFileChangeNote | null

/**
 * The note to put in front of `delivered`; null when there is none or `sent`, the body as the
 * engine reads it, is a command. A fault in the hook never fails the send.
 */
export function attachFileChangeNoteToSend(
  hook: AttachFileChangeNote | undefined,
  sessionId: string,
  sent: AgentJournalMessageItem,
  delivered: AgentJournalMessageItem
): AttachedFileChangeNote | null {
  if (!hook || !isConversationalHandoffSend(sent, undefined)) {
    return null
  }
  try {
    return hook(sessionId, delivered)
  } catch {
    return null
  }
}
