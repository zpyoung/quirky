import type { AgentJournalMessageItem } from './agent-session-journal-types'
import type { AgentSessionQueuedMessage } from './agent-session-queued-message-wire'
import { agentSessionSendBodyFingerprint } from './structured-agent-session-send-mutation'
import { structuredAgentSessionPayloadFingerprint } from './structured-agent-session-mutation'

export const MAX_QUEUE_BATCH_MESSAGES = 64
export type AgentSessionQueueBatchEntry = { messageId: string; fingerprint: string }
export type AgentSessionQueueBatchResult = { clientMessageId: string }

type QueueBatchTarget = Pick<AgentSessionQueuedMessage, 'agent' | 'options'>

export function queueBatchNeedsTargetFingerprint({ agent, options }: QueueBatchTarget): boolean {
  return agent !== undefined || (options !== undefined && Object.keys(options).length > 0)
}

export function queueBatchTargetFingerprint(
  sessionId: string,
  { messageId, fingerprint, agent, options }: QueueBatchTarget & AgentSessionQueueBatchEntry
): string {
  return structuredAgentSessionPayloadFingerprint({
    method: 'agentSession.queuedMessagesSendAll',
    sessionId,
    fields: { messageId, fingerprint, agent, options }
  })
}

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
  if (queueBatchNeedsHostUpdate(messages)) {
    return null
  }
  return messages.map(({ messageId, body, selectionFingerprint }) => ({
    messageId,
    fingerprint: selectionFingerprint ?? agentSessionSendBodyFingerprint(sessionId, body)
  }))
}

export function queueBatchNeedsHostUpdate(
  messages: readonly AgentSessionQueuedMessage[] | null
): boolean {
  return (
    messages?.some(
      (message) =>
        message.selectionFingerprint === undefined &&
        queueBatchNeedsTargetFingerprint(message) &&
        queueBatchBodyEligible(message.body)
    ) ?? false
  )
}
