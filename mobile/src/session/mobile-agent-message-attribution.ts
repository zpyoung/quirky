// The plain line naming who sent another agent's message; not a link on mobile yet.

import {
  agentMessageSendersShown,
  type AgentMessageSource
} from '../../../src/shared/agent-session-message-source'
import type { NativeChatBlock } from '../../../src/shared/native-chat-types'
import { readNativeChatPingTurn } from '../../../src/shared/native-chat-ping-turn'

const UNNAMED_SENDER = 'an agent'

type AttributionLead = 'From' | 'Message from' | 'Ping from' | 'Reply from'

/** How a chat row introduces another agent's message: a ping by handle reads as one. */
export function agentMessageLead(source: AgentMessageSource | undefined): AttributionLead {
  const orchestration = source?.orchestration
  if (orchestration?.message !== 'ping') {
    return 'Message from'
  }
  return orchestration.replyTo ? 'Reply from' : 'Ping from'
}

/** Null for the person's own message. */
export function agentMessageAttribution(
  lead: AttributionLead,
  source: AgentMessageSource | undefined
): string | null {
  if (!source) {
    return null
  }
  const ping = source.orchestration
  if (ping?.message === 'ping' && ping.handle) {
    return `${lead} @@${ping.handle}`
  }
  const { shown, more } = agentMessageSendersShown(source)
  // One name per sender, repeats included: two senders that share a name are still two.
  const names = shown.map((sender) => sender.name ?? UNNAMED_SENDER)
  return `${lead} ${names.length > 0 ? names.join(', ') : UNNAMED_SENDER}${more > 0 ? ` +${more}` : ''}`
}

/** A ping turn's words as its sender wrote them, without the wrapper the pinged agent reads. */
export function agentMessageProse(
  blocks: NativeChatBlock[],
  source: AgentMessageSource | undefined
): NativeChatBlock[] {
  if (source?.orchestration?.message !== 'ping') {
    return blocks
  }
  return blocks.map((block) =>
    block.type === 'text'
      ? {
          ...block,
          text: readNativeChatPingTurn({ from: source, text: block.text })?.text ?? block.text
        }
      : block
  )
}
