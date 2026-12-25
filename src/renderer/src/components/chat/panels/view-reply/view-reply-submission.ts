import { agentSessionWriteFailureText } from '@/components/native-chat/agent-session-write-notice-text'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { viewAnswerer } from '../../../../../../shared/view-spec/view-answerer'
import type { AnswerView } from '../../../../../../shared/view-spec/view-reply-progress'

/** Answers a view of one chat on the host that owns it. Never rejects. */
export function viewAnswererFor(
  target: RuntimeClientTarget,
  sessionId: string,
  fence: number
): AnswerView {
  return viewAnswerer(
    {
      call: (method, params) => callStructuredAgentSession<unknown>(target, method, params),
      rpcErrorCode: (error) => (error instanceof RuntimeRpcCallError ? error.code : undefined),
      refusalText: (refusal) => agentSessionWriteFailureText(refusal, 'answer')
    },
    sessionId,
    fence
  )
}
