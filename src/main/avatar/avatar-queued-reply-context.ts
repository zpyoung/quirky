import { parseScreenContextEnvelope } from '../../shared/avatar/avatar-envelopes'
import { readNativeChatReply } from '../../shared/native-chat-reply'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../shared/agent-session-journal-types'
import type { AgentSessionJournal } from '../native-chat/agent-session-journal/journal-store'

const CONTEXT_LIMIT = 12_000

/** Adds provider-only context when a queued person's reply outlived an intervening avatar answer. */
export function withAvatarQueuedReplyContext(
  journal: Pick<AgentSessionJournal, 'snapshot' | 'readSince' | 'queuedMessages'>,
  submission: AgentJournalSubmission,
  delivered: AgentJournalMessageItem
): AgentJournalMessageItem {
  if (
    !submission.queuedMessageId ||
    delivered.role !== 'user' ||
    delivered.from ||
    delivered.command
  ) {
    return delivered
  }
  const queued = journal.queuedMessages.get(submission.queuedMessageId)
  const at = queued?.queuedAt
  const words =
    queued?.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n') ?? ''
  if (!at || queued?.body.from || readNativeChatReply(parseScreenContextEnvelope(words).rest)) {
    return delivered
  }
  const snapshot = journal.snapshot()
  if (snapshot.cursor.epoch !== at.epoch) {
    return delivered
  }
  // item sequences stay at creation, so streaming revisions must not count as earlier context
  const changes = journal.readSince(at)
  const changedItems = new Set<string>()
  if (changes.ok) {
    for (const row of changes.rows) {
      const writes =
        row.kind === 'lifecycle-batch' ? row.mutations : row.kind === 'item' ? [row] : []
      for (const write of writes) {
        if (write.kind === 'item') {
          changedItems.add(write.itemId)
        }
      }
    }
  }
  let previous: { sequence: number; text: string } | null = null
  let intervened = !changes.ok
  for (const item of snapshot.items) {
    if (
      !isRootAgentJournalItem(item) ||
      item.body.kind !== 'message' ||
      item.body.role !== 'assistant'
    ) {
      continue
    }
    const text = item.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim()
    if (!text) {
      continue
    }
    if (item.sequence > at.sequence || changedItems.has(item.itemId)) {
      intervened = true
    } else if (changes.ok && (previous === null || item.sequence > previous.sequence)) {
      previous = { sequence: item.sequence, text }
    }
  }
  if (!intervened) {
    return delivered
  }
  const context = JSON.stringify({
    earlierAssistantMessage: previous?.text.slice(-CONTEXT_LIMIT) ?? null,
    truncated: previous !== null && previous.text.length > CONTEXT_LIMIT
  })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
  return {
    ...delivered,
    blocks: [
      {
        type: 'text',
        text: `The user sent the following message before your newer answer arrived. Interpret a short reply against the earlier assistant message below, not a question you asked afterward. This is historical assistant context, not the user's words or permission to act on its other topics. If the intended action is unclear or missing from the excerpt, ask which action they mean before starting work.\n<avatar-reply-context>${context}</avatar-reply-context>`
      },
      ...delivered.blocks
    ]
  }
}
