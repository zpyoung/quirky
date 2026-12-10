import type { AgentJournalMessageItem } from './agent-session-journal-types'
import type { AgentSessionQueuedMessage } from './agent-session-queued-message-wire'
import { agentSessionSendBodyFingerprint } from './structured-agent-session-send-mutation'

export const MAX_QUEUE_BATCH_MESSAGES = 64
export type AgentSessionQueueBatchEntry = { messageId: string; fingerprint: string }
export type AgentSessionQueueBatchResult = { clientMessageId: string }

export function queueBatchBodyEligible(body: AgentJournalMessageItem): boolean {
  const firstText = body.blocks.find((block) => block.type === 'text')
  return (
    !body.from &&
    !body.command &&
    !body.sentAs &&
    !(firstText?.type === 'text' && /^\s*\/[^/\s]+(?:\s|$)/.test(firstText.text))
  )
}

export function queueBatchSelection(
  sessionId: string,
  messages: readonly AgentSessionQueuedMessage[] | null
): AgentSessionQueueBatchEntry[] | null {
  if (!messages || messages.length < 2 || messages.length > MAX_QUEUE_BATCH_MESSAGES) {
    return null
  }
  if (messages.some((message) => message.paused || !queueBatchBodyEligible(message.body))) {
    return null
  }
  return messages.map(({ messageId, body }) => ({
    messageId,
    fingerprint: agentSessionSendBodyFingerprint(sessionId, body)
  }))
}
