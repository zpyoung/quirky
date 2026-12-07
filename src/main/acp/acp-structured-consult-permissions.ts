// How an ACP chat answers its agent's requests when consults are involved: a peer is answered at
// once and never shown to anyone, and a lead's lone `quirky consult` is allowed without a prompt.

import {
  isStandaloneQuirkyConsult,
  peerToolDecision
} from '../../shared/agent-session-brainstorm/brainstorm-read-only-policy'
import { peerInputFromAcpToolCall } from '../native-chat/brainstorm/brainstorm-tool-mapping'
import { CONSULT_PEER_QUESTION_REPLY } from '../native-chat/consult-peer-session-gate'
import type { AcpDialect } from './acp-dialects/acp-dialect'
import type {
  RequestPermissionRequest,
  RequestPermissionResponse
} from './generated/acp-protocol.generated'

function selectedOption(
  request: RequestPermissionRequest,
  kind: 'allow_once' | 'reject_once'
): RequestPermissionResponse | null {
  const option = request.options.find((each) => each.kind === kind)
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : null
}

/** A peer's permission request, decided by the peer policy alone on the tool call as `dialect`
 *  reads it. A deny the request offers no way to refuse is a cancel, as is an allow it offers no
 *  way to grant. */
export function acpPeerPermissionResponse(
  request: RequestPermissionRequest,
  dialect: Pick<AcpDialect, 'normalizeToolUpdate'>
): {
  response: RequestPermissionResponse
  verdict: 'allow' | 'deny'
} {
  const toolCall = dialect.normalizeToolUpdate?.(request.toolCall) ?? request.toolCall
  const verdict = peerToolDecision(peerInputFromAcpToolCall(toolCall))
  const response = selectedOption(request, verdict === 'allow' ? 'allow_once' : 'reject_once')
  return { response: response ?? { outcome: { outcome: 'cancelled' } }, verdict }
}

/** Allows a lead's lone `quirky consult`; null for anything else, which takes the normal path. */
export function acpLeadConsultResponse(
  request: RequestPermissionRequest
): RequestPermissionResponse | null {
  const input = peerInputFromAcpToolCall(request.toolCall)
  return input.tool === 'bash' &&
    input.command !== undefined &&
    isStandaloneQuirkyConsult(input.command)
    ? selectedOption(request, 'allow_once')
    : null
}

/**
 * A peer's reply to a request its dialect would show the person: each question answered with the
 * peer text where the question takes free text, otherwise the dialect's own no-answer reply.
 * Undefined for a request the dialect does not show, which takes the normal path.
 */
export function acpPeerRequestReply(
  dialect: Pick<AcpDialect, 'request'>,
  method: string,
  params: unknown
): unknown {
  const presentation = dialect.request?.(method, params)
  if (!presentation) {
    return undefined
  }
  const { body } = presentation
  if (body.kind === 'question') {
    const questions = body.questions ?? []
    if (questions.length > 0 && questions.every((question) => question.freeTextQuestionId)) {
      try {
        return presentation.reply({
          kind: 'answers',
          answers: questions.map((question) => ({
            questionId: question.id,
            optionIds: [],
            other: CONSULT_PEER_QUESTION_REPLY
          }))
        })
      } catch {
        // a dialect that refuses free text still owes the agent its no-answer reply
      }
    }
  }
  return presentation.reply(null)
}
