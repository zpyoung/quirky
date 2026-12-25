import {
  agentSessionRpcErrorFailure,
  readAgentSessionErrorRefusal,
  type AgentSessionWriteRefusal
} from '../agent-session-write-failure'
import { structuredAgentSessionPayloadFingerprint } from '../structured-agent-session-mutation'
import { ViewReplyResultSchema } from './view-interaction-record'
import type { AnswerView } from './view-reply-progress'

const METHOD = 'agentSession.view.reply'

/** What each kind of client brings to an answer; the rest is the same everywhere. */
type ViewReplyTransport = {
  /** Calls the host that owns the chat, and throws what the client's other calls throw. */
  call: (method: string, params: unknown) => Promise<unknown>
  /** The code of an error the host answered with; undefined when no answer came back. */
  rpcErrorCode: (error: unknown) => string | undefined
  refusalText: (refusal: AgentSessionWriteRefusal) => string
}

/** Answers a view of one chat on the host that owns it. Never rejects. */
export function viewAnswerer(
  { call, rpcErrorCode, refusalText }: ViewReplyTransport,
  sessionId: string,
  fence: number
): AnswerView {
  return async (reply, operationId) => {
    const fields = { ...reply }
    try {
      const answered = await call(METHOD, {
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
      const failure = readAgentSessionErrorRefusal(error)
        ? null
        : agentSessionRpcErrorFailure(rpcErrorCode(error))
      return failure?.kind === 'refused'
        ? { ok: false, reason: 'session-refused', message: refusalText(failure) }
        : null
    }
  }
}
