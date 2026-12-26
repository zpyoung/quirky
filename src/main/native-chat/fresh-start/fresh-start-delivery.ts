// Puts a fresh start's handoff ahead of the new chat's next conversational send, for the adapter
// only. The journal keeps the person's words.

import { agentSessionFailureFact } from '../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import type { AgentSessionDispatchOutcome } from '../agent-session-wire/structured-agent-session-adapter'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { OweCarriedContextAgain } from '../agent-session-wire/structured-agent-session-carried-context'
import {
  isConversationalHandoffSend,
  withHandoffText
} from '../harness-switch/harness-switch-handoff-delivery'

type FreshStartToSend = {
  text: string
  markSent: () => Promise<OweCarriedContextAgain | void>
}

/** Null when the chat owes no handoff; `held` when the send may not go out without a new approval. */
export type AttachFreshStart = (sessionId: string) => Promise<FreshStartToSend | 'held' | null>

/**
 * Whether a `sent` fresh start must be owed again after a host restart. Only the
 * exact persisted opener submission reconciled as recovered by a prior host
 * (its writer died mid-dispatch), with still no provider turn in the successor
 * journal, proves the send never landed; a live host's own sends carry no such
 * marker, so a quick second send is never re-armed here.
 */
export function sentFreshStartNeedsRecovery(
  journal: AgentSessionJournal,
  messageId: string
): boolean {
  return (
    journal.newestTurn() === null &&
    journal
      .snapshot()
      .submissions.some(
        (submission) => submission.clientMessageId === messageId && submission.recovered === true
      )
  )
}

type AttachedFreshStart =
  | { body: AgentJournalMessageItem; markSent: FreshStartToSend['markSent'] }
  | { rejected: AgentSessionDispatchOutcome }

/** `sent` is the body as the engine reads it, against the `commands` it knows; `delivered` may
 *  already carry other context. A fault rejects the send: without its handoff the new agent would act
 *  on nothing the person asked. */
export async function attachFreshStartToSend(
  hook: AttachFreshStart | undefined,
  sessionId: string,
  commands: readonly AgentSessionSlashCommand[] | undefined,
  sent: AgentJournalMessageItem,
  delivered: AgentJournalMessageItem
): Promise<AttachedFreshStart | null> {
  if (!hook || !isConversationalHandoffSend(sent, commands)) {
    return null
  }
  const owed = await hook(sessionId).catch(() => 'held' as const)
  return owed === null
    ? null
    : owed === 'held'
      ? {
          rejected: {
            state: 'rejected',
            ...agentSessionFailureWords(
              agentSessionFailureFact('hostFault', { neverReachedAgent: true }),
              { surface: 'rejection' }
            )
          }
        }
      : { body: withHandoffText(delivered, owed.text), markSent: owed.markSent }
}
