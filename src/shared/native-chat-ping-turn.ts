// How a chat draws a turn another agent's ping started: attributed to the sender, showing what the
// sender wrote rather than the provider-facing wrapper `formatAgentMentionTurn` puts around it.

import { unwrapAgentMentionTurnText } from './agent-mention-turn-text'
import {
  readAgentMessageSource,
  type AgentMentionPingMessage
} from './agent-session-message-source'

export type NativeChatPingTurn = {
  ping: AgentMentionPingMessage
  /** The sender's own words. */
  text: string
}

/** Whether a message is another agent's ping, whose text carries the wrapper its agent reads. */
export function isNativeChatPing(from: unknown): boolean {
  return readAgentMessageSource(from)?.orchestration?.message === 'ping'
}

/** The ping a user-role message carries, with its text unwrapped; null for any other message. */
export function readNativeChatPingTurn(message: {
  from?: unknown
  text: string
}): NativeChatPingTurn | null {
  const orchestration = readAgentMessageSource(message.from)?.orchestration
  if (orchestration?.message !== 'ping') {
    return null
  }
  return { ping: orchestration, text: unwrapAgentMentionTurnText(message.text) }
}
