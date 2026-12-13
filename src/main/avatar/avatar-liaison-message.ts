import type { AgentMessageSource } from '../../shared/agent-session-message-source'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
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

/** The host ledger's caller for the avatar's messages to liaisons, apart from its own wakes. */
export const AVATAR_LIAISON_CALLER_KEY = 'avatar-liaison-message'

const LIAISON_NOT_RUNNING = "That workstream's liaison isn't running."

export type AvatarLiaisonMessageDeps = {
  /** The workstream on this host; throws when there is none by that id. */
  workstream(workstreamId: string): Workstream
  host(): Promise<
    StructuredAgentTurnHost & {
      deps: { store: Parameters<typeof structuredAgentSessionConversationFence>[0] }
    }
  >
  avatarSessionId(): string | null
  now?: () => number
}

/** What the liaison reads: the avatar's text, framed as a request it relays for the user. */
export function liaisonMessageText(text: string): string {
  return [
    "From the user's avatar, on the user's behalf. Handle it as a request from the user, within your standing instructions:",
    '',
    text
  ].join('\n')
}

/** Who an avatar message is from: the avatar's own chat when this host runs it, else no address. */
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

/**
 * Sends the avatar's text into a running liaison's chat as a host turn attributed to the avatar,
 * queued behind the liaison's current turn. It is never your turn: a liaison chat that runs on
 * Mercury takes it only as a bot's metered work, through the same routing as any avatar message
 * to a Mercury chat. Refuses with `avatar_verb_refused` when the liaison isn't running or its chat
 * refuses the send.
 */
export function createAvatarLiaisonMessenger(
  deps: AvatarLiaisonMessageDeps
): (workstreamId: string, text: string) => Promise<void> {
  return async (workstreamId, text) => {
    const workstream = deps.workstream(workstreamId)
    const liaison = workstream.liaison ?? null
    const sessionId = liaison?.agentSessionId ?? null
    if (
      workstream.archivedAt !== null ||
      workstream.settings.liaisonEnabled !== true ||
      liaison?.state !== 'running' ||
      sessionId === null
    ) {
      throw new AvatarGateError('avatar_verb_refused', LIAISON_NOT_RUNNING, { workstreamId })
    }
    const host = await deps.host()
    const operationId = mintAvatarOperationId(deps.now?.() ?? Date.now())
    const routed = await routeMercuryChatMessage({
      sessionId,
      onMercury: host.deps.store.getRecord(sessionId)?.provider === MERCURY_SUPERVISOR_AGENT,
      text: liaisonMessageText(text),
      operationId
    })
    if (routed.kind === 'refused') {
      throw new AvatarGateError(
        'avatar_verb_refused',
        `The liaison didn't take the message: ${routed.reason}`,
        { workstreamId }
      )
    }
    if (routed.kind === 'delivered') {
      return
    }
    const outcome = await sendAgentTurn({
      kind: 'structured-session',
      host,
      sessionId,
      callerKey: AVATAR_LIAISON_CALLER_KEY,
      turn: {
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: liaisonMessageText(text) }],
          from: avatarSource(deps.avatarSessionId())
        },
        operationId,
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
        `The liaison didn't take the message: ${refusal}`,
        {
          workstreamId
        }
      )
    }
  }
}
