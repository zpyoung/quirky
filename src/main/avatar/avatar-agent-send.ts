import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../shared/agent-session-message-source'
import { AVATAR_MESSAGE_HEADER } from '../../shared/avatar/avatar-agent-contract'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import { formatQuirkySessionAddress, isQuirkySessionId } from '../../shared/quirky-session-address'
import { routeMercuryChatMessage } from '../mercury-supervisor/mercury-supervisor-chat-intake'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import { agentMessageSender } from '../runtime/orchestration/agent-message-sender'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost
} from '../runtime/orchestration/send-agent-turn'
import { AvatarGateError } from './avatar-gate-contract'
import { AVATAR_HOME_NAME } from './avatar-home'
import { mintAvatarOperationId } from './avatar-host-turns'

/** The host ledger's caller for the avatar's messages to agents, apart from its own wakes. */
export const AVATAR_AGENT_CALLER_KEY = 'avatar-agent-message'

export type AvatarAgentSendDeps = {
  host(): Promise<
    StructuredAgentTurnHost & {
      deps: { store: Parameters<typeof structuredAgentSessionConversationFence>[0] }
    }
  >
  avatarSessionId(): string | null
  now?: () => number
}

export function avatarSource(sessionId: string | null): AgentMessageSource {
  const address = sessionId !== null && isQuirkySessionId(sessionId) ? sessionId : null
  return {
    kind: 'agent',
    senders:
      address === null
        ? []
        : [agentMessageSender(formatQuirkySessionAddress(address), null, () => AVATAR_HOME_NAME)],
    orchestration: null
  }
}

// a host that doesn't run the avatar has no chat to point the sender at, but the name still shows
const UNADDRESSED_AVATAR_SENDER: AgentMessageSender = {
  party: { address: 'avatar', terminalHandle: null, quirkySessionId: null },
  name: AVATAR_HOME_NAME
}

function avatarAgentSource(avatarSessionId: string | null): AgentMessageSource {
  const source = avatarSource(avatarSessionId)
  return source.senders.length > 0 ? source : { ...source, senders: [UNADDRESSED_AVATAR_SENDER] }
}

/**
 * Who a message to an agent is from: the header line the agent reads first, and the sender its
 * chat shows. Absent means the avatar, so avatar messages stay byte-identical.
 */
export type AgentSpeaker = { header: string; from: AgentMessageSource }

/** What the agent reads: the speaker's text under the line that says who is speaking. */
export function avatarAgentMessageText(
  text: string,
  header: string = AVATAR_MESSAGE_HEADER
): string {
  return `${header}\n${text}`
}

/**
 * Sends the avatar's text, or a bot's when `speaker` names one, into a structured chat as a host
 * turn attributed to that speaker, queued behind the chat's current turn. Pass the caller's
 * `operationId` so a retried request replays the host's recorded answer instead of sending twice.
 * Throws `avatar_verb_refused` when the chat isn't running or refuses the send.
 */
export async function sendAvatarAgentMessage(
  deps: AvatarAgentSendDeps,
  sessionId: string,
  text: string,
  operationId?: string,
  speaker?: AgentSpeaker
): Promise<void> {
  const host = await deps.host()
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    throw new AvatarGateError('avatar_verb_refused', "That chat isn't running.", { sessionId })
  }
  const sentAs = operationId ?? mintAvatarOperationId(deps.now?.() ?? Date.now())
  const routed = await routeMercuryChatMessage({
    sessionId,
    onMercury: record.provider === MERCURY_SUPERVISOR_AGENT,
    text: avatarAgentMessageText(text, speaker?.header),
    operationId: sentAs
  })
  if (routed.kind === 'refused') {
    throw new AvatarGateError('avatar_verb_refused', routed.reason, { sessionId })
  }
  if (routed.kind === 'delivered') {
    return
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
        blocks: [{ type: 'text', text: avatarAgentMessageText(text, speaker?.header) }],
        from: speaker?.from ?? avatarAgentSource(deps.avatarSessionId())
      },
      operationId: sentAs,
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
