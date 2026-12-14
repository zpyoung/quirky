import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import {
  mercuryDispatchOrigins,
  type MercuryDispatchOrigin
} from '../mercury/mercury-dispatch-origins'
import { sendAgentTurn } from '../runtime/orchestration/send-agent-turn'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { mintAvatarOperationId } from './avatar-host-turns'
import { AVATAR_WAKE_CALLER_KEY } from './avatar-runtime-ports'

/**
 * Sends a Mercury avatar's briefing seed as its first message, under an id marked with who it is
 * from: you when you turned the avatar on, metered unattended work when Quirky restarted it. A seed
 * with no origin is refused by the Mercury chat, so it never runs as an unattributed turn.
 */
export async function sendMercuryAvatarSeed(
  runtime: QuirkyRuntimeService,
  sessionId: string,
  prompt: string,
  origin: MercuryDispatchOrigin | undefined
): Promise<void> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('The agent session host is not installed.')
  }
  const operationId = mintAvatarOperationId(Date.now())
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: prompt }]
  }
  if (origin) {
    mercuryDispatchOrigins.mark({ sessionId, messageId: operationId, body }, origin)
  }
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: AVATAR_WAKE_CALLER_KEY,
    turn: {
      body,
      operationId,
      expectedRuntimeFence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      delivery: 'now'
    }
  })
  if (
    outcome.kind === 'refused' ||
    (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected')
  ) {
    throw new Error("The avatar's first message was not admitted.")
  }
}
