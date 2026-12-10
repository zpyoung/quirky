import { randomUUID } from 'node:crypto'
import { parseHoldKey } from '../../../../shared/avatar/avatar-hold-keys'
import {
  CHAT_PROMPT_APPROVAL_SOURCE_KIND,
  CHAT_PROMPT_QUESTION_SOURCE_KIND,
  type NeedsYouItem
} from '../../../../shared/needs-you/needs-you-types'
import {
  AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH,
  type AgentSessionQuestionAnswer
} from '../../../../shared/agent-session-question-answer'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../shared/structured-agent-session-mutation'
import { AvatarItemActionError } from '../../../avatar/avatar-item-action-errors'
import type { RpcContext } from '../core'
import { requireStructuredSessionHost, structuredCallerFor } from './structured-agent-session-gate'

/** Uses the live prompt mutation so the engine, not the inbox, authorizes and delivers the reply. */
export async function answerNeedsYouChatPrompt(
  context: RpcContext,
  item: NeedsYouItem,
  reply: { optionId?: string; text?: string; answers?: AgentSessionQuestionAnswer[] }
): Promise<void> {
  const key = parseHoldKey(item.holdKey)
  const stamp = item.source.chatPrompt
  const kind = item.source.kind === CHAT_PROMPT_APPROVAL_SOURCE_KIND ? 'approval' : 'question'
  if (
    key?.kind !== 'chat-prompt' ||
    !stamp ||
    (kind === 'question' && item.source.kind !== CHAT_PROMPT_QUESTION_SOURCE_KIND)
  ) {
    throw new AvatarItemActionError('prompt-gone', 'Open the chat to answer this prompt.')
  }
  if (
    reply.text !== undefined ||
    (reply.optionId === undefined) === (reply.answers === undefined) ||
    (kind === 'approval' && reply.answers !== undefined)
  ) {
    throw new AvatarItemActionError('answer-does-not-fit', 'Send one answer to this chat prompt.')
  }
  if (reply.optionId && reply.optionId.length > AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH) {
    throw new AvatarItemActionError('answer-does-not-fit', 'That option is too long.')
  }
  const { sessionId, promptId: itemId } = key
  const host = requireStructuredSessionHost(context, sessionId)
  const fence = host.deps.store.getRecord(sessionId)?.lease.runtimeFence
  if (!fence) {
    throw new AvatarItemActionError('prompt-gone', 'That prompt is no longer waiting.')
  }
  const fields = {
    itemId,
    expectedRevision: stamp.revision,
    optionId: reply.optionId,
    answers: reply.answers
  }
  const result = await host.respondToPrompt(structuredCallerFor(context), {
    ...fields,
    kind,
    expectedEpoch: stamp.epoch,
    ...(context.clientKind === 'mobile' ? { singleUseApproval: true as const } : {}),
    envelope: {
      sessionId,
      expectedRuntimeFence: fence,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: `agentSession.respondTo:${kind}`,
        sessionId,
        fields
      })
    }
  })
  if (!result.ok) {
    throw new AvatarItemActionError(
      result.refusal.code,
      result.refusal.message ?? 'The chat refused the answer.'
    )
  }
}
