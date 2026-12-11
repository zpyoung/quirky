// What a peer receives. A lead-started consult sends the lead's brief as written. An owner's `@@`
// sends the owner's message with the chat so far, or only what happened since the peer's last
// consult when its session is already open, trimmed to the peer's budget and with tool activity
// left out.

import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type { AgentMessageSource } from '../../../shared/agent-session-message-source'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../../shared/quirky-session-address'
import { switchItemAgentLabel } from '../../../shared/agent-session-switch-item'
import { markdownPromptSection } from '../../../shared/text-generation/markdown-prompt-section'
import { buildHarnessHandoff } from '../harness-switch/handoff-builder'
import { harnessHandoffBudgetTokens } from '../harness-switch/harness-switch-handoff-delivery'

/** Rows a peer never needs: what the lead ran and changed, rather than what was said. */
const DROPPED_KINDS: ReadonlySet<AgentJournalItemBody['kind']> = new Set([
  'tool-call',
  'turn-changes',
  'test-result'
])

export type OwnerConsultContext = {
  /** The message the peer receives. */
  text: string
  /** The everything-included transcript to write where `transcriptPath` points, when trimmed. */
  fullTranscript: string | null
  /** The newest lead item the peer has now seen: its next catch-up starts after it. */
  lastContextItemId: string | null
}

const PEER_PREAMBLE =
  "You're a read-only peer consulted from another chat. Answer from what you can read; you can't edit files."

/** Lead items a peer may read, oldest first. */
export function peerVisibleLeadItems(
  items: readonly AgentJournalRenderItem[]
): AgentJournalRenderItem[] {
  return items.filter((item) => !DROPPED_KINDS.has(item.body.kind))
}

export function buildOwnerConsultContext(input: {
  /** The lead's journal before the owner's message, in journal order. */
  items: readonly AgentJournalRenderItem[]
  ownerText: string
  peer: { agent: StructuredAgentId; model: string }
  /** The peer's catch-up cursor; null for a new session, which gets the whole chat. */
  sinceItemId: string | null
  transcriptPath: string
}): OwnerConsultContext {
  const items = peerVisibleLeadItems(input.items)
  const catchUp =
    input.sinceItemId !== null && items.some((item) => item.itemId === input.sinceItemId)
  const handoff = buildHarnessHandoff({
    items,
    kind: catchUp ? 'catch-up' : 'full',
    sinceItemId: catchUp ? input.sinceItemId : null,
    untilItemId: null,
    budgetTokens: harnessHandoffBudgetTokens(input.peer.agent, input.peer.model),
    pinned: {
      approvedPlan: null,
      openTodos: [],
      planDraft: null,
      carriedPrompts: []
    },
    agentLabel: switchItemAgentLabel,
    attachmentPath: (block) => block.path ?? null,
    transcriptPath: input.transcriptPath
  })
  const heading = catchUp
    ? 'What happened in the chat since you were last asked:'
    : 'The chat so far:'
  const sections = [
    markdownPromptSection('instructions', PEER_PREAMBLE),
    ...(handoff.text.length > 0
      ? [markdownPromptSection('context', `${heading}\n\n${handoff.text}`)]
      : []),
    markdownPromptSection('user_guidance', `The owner asks you:\n\n${input.ownerText}`)
  ]
  return {
    text: sections.join('\n\n'),
    fullTranscript: handoff.trimmed ? handoff.fullTranscript : null,
    lastContextItemId: items.at(-1)?.itemId ?? input.sinceItemId
  }
}

/** The lead as the sender a peer's tab shows on each brief; null for an id mail can't address. */
export function leadMessageSource(
  leadSessionId: string,
  leadName: string | null
): AgentMessageSource | null {
  if (!isQuirkySessionId(leadSessionId)) {
    return null
  }
  return {
    kind: 'agent',
    senders: [
      {
        party: {
          address: formatQuirkySessionAddress(leadSessionId),
          terminalHandle: null,
          quirkySessionId: leadSessionId
        },
        name: leadName
      }
    ],
    orchestration: null
  }
}
