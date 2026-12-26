// Puts a fresh start's handoff ahead of the new chat's next conversational send, for the adapter
// only. The journal keeps the person's words.

import { agentSessionFailureFact } from '../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import type {
  AgentJournalMessageItem,
  AgentJournalPlainStatusItem
} from '../../../shared/agent-session-journal-types'
import type { FreshStartRecords } from './fresh-start-records'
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
export type AttachFreshStart = (
  sessionId: string,
  clientMessageId: string
) => Promise<FreshStartToSend | 'held' | null>

/**
 * Whether a 'sent' fresh start may be owed again, and only on explicit
 * reauthorization. Delivery stays ambiguous by design (doubt is never proof of
 * non-delivery): recovery requires the exact persisted opener submission to be
 * the latest send, still without any provider turn, and never fires for a send
 * this host itself marked sent. Authorization is consumed by the decision, so
 * recovery can happen at most once and ordinary sends never re-arm it.
 */
export function sentFreshStartNeedsRecovery(
  journal: AgentSessionJournal,
  messageId: string,
  currentClientMessageId: string
): boolean {
  const submission = journal.submission(messageId)
  if (!submission || submission.dispatchState !== 'accepted' || journal.newestTurn() !== null) {
    return false
  }
  return !journal
    .submissions()
    .some(
      (other) =>
        other.clientMessageId !== messageId &&
        other.clientMessageId !== currentClientMessageId &&
        (other.dispatchState === 'accepted' || other.dispatchState === 'pending')
    )
}

/** Per-host gate: sends this host marked sent are never recovered here, and an
 *  explicit fresh-start action must authorize recovery before it is consumed. */
export function createSentFreshStartRecovery() {
  const sentHere = new Set<string>()
  const authorized = new Map<string, string>()
  return {
    forget: (sessionId: string) => {
      sentHere.delete(sessionId)
      authorized.delete(sessionId)
    },
    noteSent: (sessionId: string) => {
      sentHere.add(sessionId)
    },
    authorize: (sessionId: string, targetClientMessageId: string) => {
      authorized.set(sessionId, targetClientMessageId)
    },
    consume: (
      sessionId: string,
      journal: AgentSessionJournal | undefined,
      messageId: string,
      currentClientMessageId: string
    ): boolean => {
      // Bound to one named continuation: other sends neither consume nor fire it.
      if (authorized.get(sessionId) !== currentClientMessageId) {
        return false
      }
      authorized.delete(sessionId)
      return (
        !sentHere.has(sessionId) &&
        journal !== undefined &&
        sentFreshStartNeedsRecovery(journal, messageId, currentClientMessageId)
      )
    }
  }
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
  clientMessageId: string,
  commands: readonly AgentSessionSlashCommand[] | undefined,
  sent: AgentJournalMessageItem,
  delivered: AgentJournalMessageItem
): Promise<AttachedFreshStart | null> {
  if (!hook || !isConversationalHandoffSend(sent, commands)) {
    return null
  }
  const owed = await hook(sessionId, clientMessageId).catch(() => 'held' as const)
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

/** Says in the old chat where its request went. One that can't be written is said next time. */
export async function tellFreshStart(
  parentId: string,
  journal: AgentSessionJournal,
  freshStarts: Pick<FreshStartRecords, 'preparing' | 'untold' | 'markStarted' | 'markTold'>,
  hasRecord: (sessionId: string) => unknown,
  fence: number
): Promise<void> {
  for (const start of freshStarts.preparing(parentId)) {
    if (hasRecord(start.successorId)) {
      freshStarts.markStarted(start.successorId)
    }
  }
  for (const { successorId } of freshStarts.untold(parentId)) {
    const body: AgentJournalPlainStatusItem = {
      kind: 'status',
      text: 'This request goes on in a new chat, started fresh. Nothing here was changed.',
      startedFreshAs: successorId
    }
    await journal.appendItem(
      { provider: 'quirky', clientMessageId: `fresh-start:${successorId}` },
      body,
      {
        fence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    freshStarts.markTold(successorId)
  }
}
