import { translate } from '@/i18n/i18n'
import {
  agentMessageSendersShown,
  type AgentMessageSource
} from '../../../../../shared/agent-session-message-source'

const MAX_NAMED_SENDERS = 3

/**
 * The line naming who sent a user-role message that another agent wrote through Quirky, such as
 * "Message from Avatar". Null for the person's own message.
 */
export function turnMessageAttribution(source: AgentMessageSource | undefined): string | null {
  if (!source) {
    return null
  }
  const unnamed = translate('components.chat.turn.unnamedSender', 'an agent')
  const { shown, more } = agentMessageSendersShown(source, MAX_NAMED_SENDERS)
  const names =
    shown.length > 0 ? shown.map((sender) => sender.name ?? unnamed).join(', ') : unnamed
  return translate('components.chat.turn.messageFrom', 'Message from {{names}}{{more}}', {
    names,
    more: more > 0 ? ` +${more}` : ''
  })
}
