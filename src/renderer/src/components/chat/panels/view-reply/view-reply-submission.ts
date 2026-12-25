import { agentSessionWriteFailureText } from '@/components/native-chat/agent-session-write-notice-text'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import {
  agentSessionRpcErrorFailure,
  readAgentSessionErrorRefusal
} from '../../../../../../shared/agent-session-write-failure'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../../shared/structured-agent-session-mutation'
import { ViewReplyResultSchema } from '../../../../../../shared/view-spec/view-interaction-record'
import type { AnswerView } from '../../../../../../shared/view-spec/view-reply-progress'

const METHOD = 'agentSession.view.reply'

/** Answers a view of one chat on the host that owns it. Never rejects. */
export function viewAnswererFor(
  target: RuntimeClientTarget,
  sessionId: string,
  fence: number
): AnswerView {
  return async (reply, operationId) => {
    const fields = { ...reply }
    try {
      const answered = await callStructuredAgentSession<unknown>(target, METHOD, {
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
      })
      const result = ViewReplyResultSchema.safeParse(answered).data
      return result && (result.ok || result.reason !== 'operation-unknown') ? result : null
    } catch (error) {
      // a thrown refusal is no proof: the host may have written the answer first
      const failure =
        error instanceof RuntimeRpcCallError && !readAgentSessionErrorRefusal(error)
          ? agentSessionRpcErrorFailure(error.code)
          : null
      return failure?.kind === 'refused'
        ? {
            ok: false,
            reason: 'session-refused',
            message: agentSessionWriteFailureText(failure, 'answer')
          }
        : null
    }
  }
}
