import {
  agentSessionWriteNoticeEnglish,
  agentSessionWriteNoticeParts
} from '../../../../src/shared/agent-session-refusal-notice'
import {
  agentSessionRpcErrorFailure,
  readAgentSessionErrorRefusal
} from '../../../../src/shared/agent-session-write-failure'
import { structuredAgentSessionPayloadFingerprint } from '../../../../src/shared/structured-agent-session-mutation'
import { ViewReplyResultSchema } from '../../../../src/shared/view-spec/view-interaction-record'
import type { AnswerView } from '../../../../src/shared/view-spec/view-reply-progress'
import type { RpcClient } from '../../transport/rpc-client'
import {
  AgentSessionRpcResponseError,
  callAgentSession,
  STRUCTURED_SEND_TIMEOUT_MS
} from '../mobile-structured-agent-session-rpc'

const METHOD = 'agentSession.view.reply'

/** Answers a decision of one chat on the paired host that owns it. Never rejects, and never waits
 *  for a connection: an answer is sent by a press, not by a reconnect. */
export function mobileDecisionAnswerer(
  client: RpcClient,
  sessionId: string,
  fence: number
): AnswerView {
  return async (reply, operationId) => {
    const fields = { ...reply }
    try {
      const answered = await callAgentSession<unknown>(
        client,
        METHOD,
        {
          envelope: {
            sessionId,
            clientOperationId: operationId,
            expectedRuntimeFence: fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: METHOD,
              sessionId,
              fields
            })
          },
          ...fields
        },
        STRUCTURED_SEND_TIMEOUT_MS,
        { failWhenDisconnected: true }
      )
      const result = ViewReplyResultSchema.safeParse(answered).data
      return result && (result.ok || result.reason !== 'operation-unknown') ? result : null
    } catch (error) {
      // a thrown refusal is no proof: the host may have written the answer first
      const failure =
        error instanceof AgentSessionRpcResponseError && !readAgentSessionErrorRefusal(error)
          ? agentSessionRpcErrorFailure(error.code)
          : null
      return failure?.kind === 'refused'
        ? {
            ok: false,
            reason: 'session-refused',
            message: agentSessionWriteNoticeEnglish(agentSessionWriteNoticeParts(failure, 'answer'))
          }
        : null
    }
  }
}
