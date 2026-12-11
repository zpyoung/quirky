import type { AgentSessionSendResult } from '../../../src/shared/agent-session-wire'
import type { AgentSessionRefusalReference } from '../../../src/shared/agent-session-wire-refusals'
import type {
  AgentJournalCursor,
  AgentJournalSkillRef
} from '../../../src/shared/agent-session-journal-types'
import {
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment
} from '../../../src/shared/structured-agent-session-send-mutation'
import {
  CHAT_MESSAGE_TOO_LARGE,
  structuredChatPromptFits
} from '../../../src/shared/rpc-contract/structured-agent-session-message-params'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import {
  requestStructuredAgentSessionMutation,
  timeoutForDeadline
} from './mobile-structured-agent-session-rpc'
import { mobileStructuredSendDelivery } from './mobile-structured-send-delivery'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'

export async function sendMobileStructuredAgentSessionMessage(input: {
  client: Pick<RpcClient, 'sendRequest'>
  sessionId: string
  expectedRuntimeFence: number
  text: string
  attachments: readonly StructuredAgentSessionAttachment[]
  /** Sent only when the host advertises `agent-session.queued-messages.v1`. */
  delivery?: 'queue-if-active'
  queuedAgent?: string
  /** Sent only when the host advertises `agent-session.send-options.v1`. */
  options?: Readonly<Record<string, string>>
  planSend?: 'supported' | 'unsupported'
  usageLimitContinuationOfTurnItemId?: string
  /** Sent only when the host advertises `agent-session.send-skills.v1`. */
  skills?: readonly AgentJournalSkillRef[]
  deadline?: number
  /** The id the host records the message under. */
  clientMessageId: string
  onError: MobileNativeChatSendErrorReporter
  onAccepted?: (cursor: AgentJournalCursor | undefined) => void
  onRefusal?: (refusal: AgentSessionRefusalReference) => void
}): Promise<MobileNativeChatSendOutcome> {
  if (input.planSend === 'unsupported') {
    input.onError('Update the host to send in Plan mode. Your draft was not sent.')
    return 'rejected'
  }
  const timeoutMs = timeoutForDeadline(input.deadline)
  if (timeoutMs === null) {
    input.onError('Message not sent')
    return 'rejected'
  }
  const body = structuredAgentSessionSendBody(input.text, input.attachments, input.skills)
  if (!structuredChatPromptFits(body.blocks)) {
    input.onError(CHAT_MESSAGE_TOO_LARGE)
    return 'rejected'
  }
  const options =
    input.planSend === 'supported' ? { ...input.options, interactionMode: 'plan' } : input.options
  // Each Send is a new action, under one operation id.
  const result = await requestStructuredAgentSessionMutation<AgentSessionSendResult>({
    client: input.client,
    method: 'agentSession.send',
    fingerprintMethod: 'agentSession.send',
    sessionId: input.sessionId,
    expectedRuntimeFence: input.expectedRuntimeFence,
    fields: {
      body,
      ...(input.delivery ? { delivery: input.delivery } : {}),
      ...(input.queuedAgent ? { queuedAgent: input.queuedAgent } : {}),
      ...(options ? { options } : {}),
      ...(input.usageLimitContinuationOfTurnItemId
        ? { usageLimitContinuationOfTurnItemId: input.usageLimitContinuationOfTurnItemId }
        : {})
    },
    clientOperationId: input.clientMessageId,
    onRefusal: input.onRefusal,
    timeoutMs
  })
  const outcome = mobileStructuredSendDelivery(result)
  if (outcome.error !== null) {
    input.onError(outcome.error)
  }
  if (outcome.outcome === 'accepted' && result.status === 'accepted') {
    input.onAccepted?.(result.cursor)
  }
  return outcome.outcome
}
