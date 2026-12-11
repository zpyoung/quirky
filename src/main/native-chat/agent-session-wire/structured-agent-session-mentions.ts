// Writes the `mention` journal items a ping leaves in a chat: the ping it sent, or the display-only
// reply to a ping its user sent. Written outside any provider event, as `quirky view` writes
// visuals, so no agent sees them and no turn starts.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import type { AgentJournalMentionItem } from '../../../shared/agent-session-mention-item'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'

export class StructuredAgentSessionMentionWriteRefused extends Error {}

export async function writeStructuredAgentSessionMention(args: {
  store: StructuredAgentSessionHostDeps['store']
  sessionId: string
  journal: AgentSessionJournal
  identity: AgentJournalItemIdentity
  body: AgentJournalMentionItem
}): Promise<void> {
  if (args.store.readOnly) {
    throw new StructuredAgentSessionMentionWriteRefused(
      'A newer Quirky wrote this chat; this one cannot write to it.'
    )
  }
  const running = args.journal.runningTurn()
  // a revision of an existing item keeps the turn it was first written in
  const existing = args.journal.item(agentJournalItemKey(args.identity))
  const options = {
    fence: structuredAgentSessionConversationFence(args.store, args.sessionId),
    turnScope:
      existing?.turnScope ??
      (running
        ? { kind: 'turn' as const, turnItemId: running.item.itemId }
        : AGENT_JOURNAL_THREAD_SCOPE)
  }
  const expectedEpoch = args.body.structuredDelivery?.senderEpoch
  if (expectedEpoch) {
    await args.journal.appendResolvedItem(
      () =>
        args.journal.epoch === expectedEpoch ? { identity: args.identity, body: args.body } : null,
      options
    )
  } else {
    await args.journal.appendItem(args.identity, args.body, options)
  }
}
