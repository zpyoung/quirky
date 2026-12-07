import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../shared/agent-session-message-source'
import { AVATAR_MESSAGE_HEADER } from '../../shared/avatar/avatar-agent-contract'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import { sendAgentTurn } from '../runtime/orchestration/send-agent-turn'
import { AvatarGateError } from './avatar-gate-contract'
import { AVATAR_HOME_NAME } from './avatar-home'
import { mintAvatarOperationId } from './avatar-host-turns'
import { avatarSource, type AvatarLiaisonMessageDeps } from './avatar-liaison-message'

/** The host ledger's caller for the avatar's messages to agents, apart from its own wakes. */
export const AVATAR_AGENT_CALLER_KEY = 'avatar-agent-message'

export type AvatarAgentSendDeps = Pick<AvatarLiaisonMessageDeps, 'host' | 'avatarSessionId' | 'now'>

// a host that doesn't run the avatar has no chat to point the sender at, but the name still shows
const UNADDRESSED_AVATAR_SENDER: AgentMessageSender = {
  party: { address: 'avatar', terminalHandle: null, quirkySessionId: null },
  name: AVATAR_HOME_NAME
}

function avatarAgentSource(avatarSessionId: string | null): AgentMessageSource {
  const source = avatarSource(avatarSessionId)
  return source.senders.length > 0 ? source : { ...source, senders: [UNADDRESSED_AVATAR_SENDER] }
}

/** What the agent reads: the avatar's text under the line that says who is speaking. */
export function avatarAgentMessageText(text: string): string {
  return `${AVATAR_MESSAGE_HEADER}\n${text}`
}

/**
 * Sends the avatar's text into a structured chat as a host turn attributed to the avatar, queued
 * behind the chat's current turn. Pass the caller's `operationId` so a retried request replays the
 * host's recorded answer instead of sending twice. Throws `avatar_verb_refused` when the chat
 * isn't running or refuses the send.
 */
export async function sendAvatarAgentMessage(
  deps: AvatarAgentSendDeps,
  sessionId: string,
  text: string,
  operationId?: string
): Promise<void> {
  const host = await deps.host()
  if (!host.deps.store.getRecord(sessionId)) {
    throw new AvatarGateError('avatar_verb_refused', "That chat isn't running.", { sessionId })
  }
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: AVATAR_AGENT_CALLER_KEY,
    turn: {
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: avatarAgentMessageText(text) }],
        from: avatarAgentSource(deps.avatarSessionId())
      },
      operationId: operationId ?? mintAvatarOperationId(deps.now?.() ?? Date.now()),
      expectedRuntimeFence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      delivery: 'queue'
    }
  })
  const refusal =
    outcome.kind === 'refused'
      ? outcome.refusal.message
      : outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected'
        ? (outcome.submission.reason ?? 'rejected')
        : null
  if (refusal !== null) {
    throw new AvatarGateError(
      'avatar_verb_refused',
      `The chat didn't take the message: ${refusal}`,
      {
        sessionId
      }
    )
  }
}
