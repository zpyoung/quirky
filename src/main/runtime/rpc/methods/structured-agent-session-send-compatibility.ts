import {
  AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY
} from '../../../../shared/protocol-version'
import { parseScreenContextEnvelope } from '../../../../shared/avatar/avatar-envelopes'
import { agentSessionSendSubmission } from '../../../../shared/agent-session-wire'
import { getBotServices } from '../../../bots/bot-services'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  STRUCTURED_AGENT_SESSION_SEND_TURN_WAIT_MS,
  STRUCTURED_AGENT_SESSION_START_WAIT_MS
} from '../../../native-chat/agent-session-wire/structured-agent-session-send-settlement'
import { getWorkstreamWorkerHooks } from '../../orchestration/workstream-worker-hooks'
import type { RpcContext } from '../core'
import { hasUserTransportProvenance } from '../user-transport-provenance'
import { requireStructuredSessionHost, structuredCallerFor } from './structured-agent-session-gate'
import { readsQueuedImageCards } from './structured-agent-session-queued-image-capability'

function messageText(body: Parameters<StructuredAgentSessionHost['send']>[1]['body']): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/**
 * A send answers once the host accepts it. A client that predates that answer cannot show a
 * message rejected after it, so its reply is held until the message is handed over or rejected —
 * or queued behind a running command such as `/compact`, which could outlast the client's own
 * request timeout; one that predates pending replies at all waits, as before, for the provider's
 * answer.
 */
export async function sendStructuredAgentSessionForClient(
  params: Parameters<StructuredAgentSessionHost['send']>[1],
  context: RpcContext
) {
  const host = requireStructuredSessionHost(context, params.envelope.sessionId)
  // Person provenance lets undelivered text recover as an ordinary queued card.
  const result = await host.send(structuredCallerFor(context), {
    ...params,
    userSend: true,
    queuedImageCards: readsQueuedImageCards(context)
  })
  if (
    result.ok &&
    !result.replayed &&
    hasUserTransportProvenance(context.caller, context.clientKind)
  ) {
    const sessionId = params.envelope.sessionId
    const text = messageText(params.body)
    getWorkstreamWorkerHooks().onClientChatSend?.({ sessionId, text })
    getBotServices(context.runtime)?.runtime.recordHomeInstruction(
      sessionId,
      parseScreenContextEnvelope(text).rest
    )
  }
  if (result.ok && context.publicContract === 1) {
    // A draft can be edited or delivered by another operation after this send admits it.
    const queuedMessageId =
      'queued' in result.value
        ? result.value.queued.messageId
        : result.value.submission.queuedMessageId
    const settled =
      'submission' in result.value && queuedMessageId === undefined
        ? await host.waitForSendSettlement(
            params.envelope.sessionId,
            result.value.submission.clientMessageId,
            {
              until: 'turn-id',
              epoch: result.cursor.epoch,
              budgetMs: STRUCTURED_AGENT_SESSION_SEND_TURN_WAIT_MS,
              ...(context.signal ? { signal: context.signal } : {})
            }
          )
        : undefined
    return {
      ...result,
      ...(settled ? { cursor: settled.cursor } : {}),
      value: {
        ...(settled?.value ?? result.value),
        clientMessageId: result.value.clientMessageId,
        turnId: settled?.value.turnId ?? null,
        queuedMessageId: queuedMessageId ?? settled?.value.queuedMessageId ?? null
      }
    }
  }
  const capabilities = context.clientCapabilities ?? []
  if (
    !result.ok ||
    // A queued answer only ever reaches a capable client, which renders it as-is.
    agentSessionSendSubmission(result.value)?.dispatchState !== 'pending' ||
    context.clientKind === undefined ||
    capabilities.includes(AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY)
  ) {
    return result
  }
  // The start that used to run before the reply now runs after acceptance, so both waits cover it.
  const settled = await host.waitForSendSettlement(
    params.envelope.sessionId,
    result.value.clientMessageId,
    {
      until: capabilities.includes(AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY)
        ? 'handed-over-or-behind-command'
        : 'answered',
      budgetMs: STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      ...(context.signal ? { signal: context.signal } : {})
    }
  )
  return settled ? { ...result, ...settled } : result
}
