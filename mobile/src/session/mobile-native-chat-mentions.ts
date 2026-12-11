import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { AgentJournalMentionItem } from '../../../src/shared/agent-session-mention-item'

/** Every `mention` row in the journal, by the id of the message the transcript draws for it. */
export function selectMobileMentions(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlyMap<string, AgentJournalMentionItem> {
  const mentions = new Map<string, AgentJournalMentionItem>()
  for (const item of items ?? []) {
    if (item.body.kind === 'mention') {
      mentions.set(item.itemId, item.body)
    }
  }
  return mentions
}

/** Where an outgoing ping stands; null for none, and for a status a newer host adds. */
export function mobileMentionDeliveryLabel(delivery: string | undefined): string | null {
  switch (delivery) {
    case 'accepted':
      return 'delivered'
    case 'pending':
      return 'sending'
    case 'queued':
      return 'queued behind its current turn'
    case 'undelivered':
      return 'not delivered'
    case 'unknown':
      return 'delivery unconfirmed'
    default:
      return null
  }
}

/** The line naming the other agent: the target of a ping this chat sent, or the agent that replied. */
export function mobileMentionHeading(
  mention: Pick<AgentJournalMentionItem, 'direction' | 'peer' | 'replyTo' | 'delivery'>
): string {
  const handle = `@@${mention.peer.handle}`
  if (mention.direction === 'incoming') {
    return `Reply from ${handle}`
  }
  const heading = mention.replyTo ? `Reply to ${handle}` : `To ${handle}`
  const status = mobileMentionDeliveryLabel(mention.delivery)
  return status ? `${heading} · ${status}` : heading
}
