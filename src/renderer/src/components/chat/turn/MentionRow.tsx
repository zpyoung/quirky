import { AtSign, CornerDownLeft, Send } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AgentJournalMentionItem } from '../../../../../shared/agent-session-mention-item'
import type { RenderItemOf } from '../chat-turns'
import { Prose } from './Prose'

/** A status a newer host adds draws as none. */
function mentionDeliveryLabel(delivery: string | undefined): string | null {
  switch (delivery) {
    case 'accepted':
      return translate('components.chat.turn.mentionDelivered', 'delivered')
    case 'pending':
      return translate('components.chat.turn.mentionPending', 'sending')
    case 'queued':
      return translate('components.chat.turn.mentionQueued', 'queued behind its current turn')
    case 'undelivered':
      return translate('components.chat.turn.mentionUndelivered', 'not delivered')
    case 'unknown':
      return translate('components.chat.turn.mentionUnconfirmed', 'delivery unconfirmed')
    case undefined:
    default:
      return null
  }
}

function outgoingCaption(body: AgentJournalMentionItem): string {
  const handle = body.peer.handle
  if (body.replyTo !== undefined) {
    return body.origin === 'agent'
      ? translate('components.chat.turn.mentionAgentReplyTo', 'Agent replied to @@{{handle}}', {
          handle
        })
      : translate('components.chat.turn.mentionReplyTo', 'Reply to @@{{handle}}', { handle })
  }
  return body.origin === 'agent'
    ? translate('components.chat.turn.mentionAgentTo', 'Agent pinged @@{{handle}}', { handle })
    : translate('components.chat.turn.mentionTo', 'To @@{{handle}}', { handle })
}

/**
 * A ping this chat sent, or the reply to one the user sent from it. The user's own pings sit on the
 * right like their messages; a reply sits on the left in a card, apart from this agent's prose.
 */
export function MentionRow({ item }: { item: RenderItemOf<'mention'> }): React.JSX.Element {
  const { body } = item
  if (body.direction === 'incoming') {
    return (
      <div
        data-chat-row="mention"
        data-mention-direction="incoming"
        className="flex flex-col gap-1"
      >
        <div className="flex items-center gap-1 text-2xs text-chat-foreground-faint">
          <CornerDownLeft className="size-3 shrink-0" aria-hidden="true" />
          <span>
            {translate('components.chat.turn.mentionReplied', 'Reply from @@{{handle}}', {
              handle: body.peer.handle
            })}
          </span>
        </div>
        <div className="max-w-[80%] rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere]">
          <Prose text={body.text} streaming={false} />
        </div>
      </div>
    )
  }
  const mine = body.origin === 'user'
  const delivery = mentionDeliveryLabel(body.delivery)
  const Icon = body.replyTo === undefined ? Send : AtSign
  return (
    <div
      data-chat-row="mention"
      data-mention-direction="outgoing"
      className={cn('flex flex-col gap-1', mine ? 'items-end' : 'items-start')}
    >
      <div className="flex items-center gap-1 text-2xs text-chat-foreground-faint">
        <Icon className="size-3 shrink-0" aria-hidden="true" />
        <span>{outgoingCaption(body)}</span>
        {delivery ? <span>· {delivery}</span> : null}
      </div>
      <div
        className={cn(
          'max-w-[80%] rounded-lg border border-border px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere]',
          mine ? 'bg-accent' : 'bg-card'
        )}
      >
        <p className="whitespace-pre-wrap">{body.text}</p>
      </div>
    </div>
  )
}
