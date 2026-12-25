import {
  agentSessionWriteNoticeEnglish,
  agentSessionWriteNoticeParts
} from '../../../../src/shared/agent-session-refusal-notice'
import { viewAnswerer } from '../../../../src/shared/view-spec/view-answerer'
import type { AnswerView } from '../../../../src/shared/view-spec/view-reply-progress'
import type { RpcClient } from '../../transport/rpc-client'
import {
  AgentSessionRpcResponseError,
  callAgentSession,
  STRUCTURED_SEND_TIMEOUT_MS
} from '../mobile-structured-agent-session-rpc'

/** Answers a decision of one chat on the paired host that owns it. Never rejects, and never waits
 *  for a connection: an answer is sent by a press, not by a reconnect. */
export function mobileDecisionAnswerer(
  client: RpcClient,
  sessionId: string,
  fence: number
): AnswerView {
  return viewAnswerer(
    {
      call: (method, params) =>
        callAgentSession<unknown>(client, method, params, STRUCTURED_SEND_TIMEOUT_MS, {
          failWhenDisconnected: true
        }),
      rpcErrorCode: (error) =>
        error instanceof AgentSessionRpcResponseError ? error.code : undefined,
      refusalText: (refusal) =>
        agentSessionWriteNoticeEnglish(agentSessionWriteNoticeParts(refusal, 'answer'))
    },
    sessionId,
    fence
  )
}
