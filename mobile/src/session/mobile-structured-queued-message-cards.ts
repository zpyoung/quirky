// Render models for the host-held queued drafts shown above the composer.
// The wire carries no hold copy on purpose: the caption is derived here from the
// draft's own state plus the live facts the client already holds.

import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../src/shared/agent-session-failure'
import { agentSessionFailureStatedByRow } from '../../../src/shared/agent-session-visible-failures'
import {
  agentSessionWriteNotDoneParts,
  agentSessionWriteNoticeEnglish
} from '../../../src/shared/agent-session-refusal-notice'
import type { AgentJournalSubmission } from '../../../src/shared/agent-session-journal-types'
import { dispatchWasWithdrawn } from '../../../src/shared/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionAttemptFailureParts } from '../../../src/shared/structured-agent-session-rejection-words'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueuedMessage
} from '../../../src/shared/agent-session-wire'
import { readAgentMessageSource } from '../../../src/shared/agent-session-message-source'
import { parseScreenContextEnvelope } from '../../../src/shared/avatar/avatar-envelopes'
import { readNativeChatPingTurn } from '../../../src/shared/native-chat-ping-turn'
import { mobileHarnessLabel } from './mobile-native-chat-harness-switch'
import { agentMessageAttribution, agentMessageLead } from './mobile-agent-message-attribution'

export type MobileQueuedMessageCard = {
  messageId: string
  /** The draft's words for display and for Edit's composer copy, without the avatar's screen
   *  context; a ping's own words. */
  text: string
  state: 'waiting' | 'returned'
  paused: boolean
  /** Returned, or its own send failed: the row leads with an alert. */
  needsAttention: boolean
  /** Status under the text; null for a card plainly waiting its turn, also behind an open
   *  question or in a paused queue: the question and the pause row say why. */
  caption: string | null
  /** "From <name>" on another agent's card; null on the person's. */
  attribution: string | null
  switchesAgent?: true
  /** A conversation command such as /compact: it never steers into a running turn. */
  command?: true
  /** Another agent's ping: it takes no edit, since its text shows without the wrapper it sends with. */
  ping?: true
  /** The person's accepted answer to a decision: it takes no edit. */
  answersView?: true
  /** A command card while the agent works: it offers no send until the agent is idle. */
  waitsForAgent?: true
}

function queuedMessageBodyText(body: AgentSessionQueuedMessage['body']): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

function returnedCaption(
  draft: Pick<AgentSessionQueuedMessage, 'returnedReason' | 'returnedRejection'>,
  agentName?: string,
  statedFailures: readonly AgentSessionFailureFact[] = []
): string {
  const reason = draft.returnedReason ?? null
  const rejection = draft.returnedRejection
  if (agentSessionFailureStatedByRow(rejection, statedFailures)) {
    return agentSessionWriteNoticeEnglish(agentSessionWriteNotDoneParts('send'))
  }
  if (dispatchWasWithdrawn({ dispatchState: 'rejected', reason, rejection })) {
    return 'Stopped before it was sent'
  }
  // Worded as the desktop card words it: a fact read whole decides, the host's reason is the
  // fallback, and the card's own Send is the retry, so the words leave out sending again.
  return agentSessionWriteNoticeEnglish(
    structuredAgentSessionAttemptFailureParts(
      { kind: 'rejected', reason },
      { agentName, retryControl: true },
      readWholeAgentSessionFailureFact(rejection)
    )
  )
}

/** One card's own hold: a failed conversion; the queue's pause is the list's header. */
function pausedCaption(reason: string | undefined, waitsForAgent: boolean): string {
  if (reason === QUEUED_MESSAGE_PAUSED_SEND_FAILED) {
    return waitsForAgent
      ? "Couldn't send — tap Send to retry once the agent finishes"
      : "Couldn't send — tap Send to retry"
  }
  // Absent or unknown (newer host) marker: a plain pause, promising no release rule.
  return 'Paused'
}

/** Whether Resume would send anything: a waiting card with no hold of its own, ahead of any
 *  returned card. The drain stops at a returned card, so cards behind one never go. */
export function mobileQueueHasResumableCard(cards: readonly MobileQueuedMessageCard[]): boolean {
  for (const card of cards) {
    if (card.state === 'returned') {
      return false
    }
    if (!card.paused) {
      return true
    }
  }
  return false
}

/** Cards in published order. A waiting card is hidden once a live hand-off of it arrived — a
 *  submission naming it as its `queuedMessageId` that was not rejected — as the desktop hides it:
 *  on a multi-page catch-up the shrunk list rides only the final page, so the bubble and the card
 *  would otherwise briefly show together. A rejected hand-off is what sent the draft back, so it
 *  hides nothing. Returned cards always show. */
export function mobileQueuedMessageCards(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null,
  submissions: readonly Pick<AgentJournalSubmission, 'queuedMessageId' | 'dispatchState'>[],
  facts: {
    agentWorking?: boolean
    agentName?: string
    agent?: string
    agentHostId?: string | null
    statedFailures?: readonly AgentSessionFailureFact[]
  } = {}
): MobileQueuedMessageCard[] {
  if (!queuedMessages || queuedMessages.length === 0) {
    return []
  }
  const handedOff = new Set(
    submissions.flatMap((submission) =>
      submission.queuedMessageId !== undefined && submission.dispatchState !== 'rejected'
        ? [submission.queuedMessageId]
        : []
    )
  )
  let behindReturned = false
  const cards: MobileQueuedMessageCard[] = []
  for (const draft of queuedMessages) {
    if (draft.state !== 'returned' && handedOff.has(draft.messageId)) {
      continue
    }
    const paused = draft.paused === true
    const caption =
      draft.state === 'returned'
        ? returnedCaption(draft, facts.agentName, facts.statedFailures)
        : paused
          ? pausedCaption(
              draft.pausedReason,
              draft.body.command !== undefined && facts.agentWorking === true
            )
          : behindReturned
            ? 'Waiting — a message ahead needs attention'
            : null
    const source = readAgentMessageSource(draft.body.from)
    const text = queuedMessageBodyText(draft.body)
    const ping = readNativeChatPingTurn({ from: source, text })
    cards.push({
      messageId: draft.messageId,
      text: ping?.text ?? parseScreenContextEnvelope(text).rest,
      state: draft.state,
      paused,
      needsAttention:
        draft.state === 'returned' ||
        (paused && draft.pausedReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED),
      caption,
      attribution: ping
        ? `${agentMessageLead(source)} @@${ping.ping.handle}`
        : draft.agent
          ? [
              mobileHarnessLabel(draft.agent, facts.agentHostId),
              draft.options?.model,
              draft.options?.effort
            ]
              .filter(Boolean)
              .join(' · ')
          : agentMessageAttribution('From', source),
      ...(draft.agent && facts.agent && facts.agent !== draft.agent
        ? { switchesAgent: true as const }
        : {}),
      ...(ping ? { ping: true as const } : {}),
      ...(draft.body.answersView ? { answersView: true as const } : {}),
      ...(draft.body.command !== undefined
        ? {
            command: true as const,
            ...(facts.agentWorking ? { waitsForAgent: true as const } : {})
          }
        : {})
    })
    if (draft.state === 'returned') {
      behindReturned = true
    }
  }
  return cards
}
