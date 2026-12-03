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

/** The line naming the other agent: the target of a ping this chat sent, or the agent that replied. */
export function mobileMentionHeading(
  mention: Pick<AgentJournalMentionItem, 'direction' | 'peer' | 'replyTo'>
): string {
  const handle = `@${mention.peer.handle}`
  if (mention.direction === 'incoming') {
    return `Reply from ${handle}`
  }
  return mention.replyTo ? `Reply to ${handle}` : `To ${handle}`
}
