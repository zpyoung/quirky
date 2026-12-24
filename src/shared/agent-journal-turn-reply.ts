import { isRootAgentJournalItem } from './agent-session-journal-producer'
import type { AgentJournalRenderItem } from './agent-session-journal-types'

/** The items scoped to one root turn, named by its lifecycle row's item id. */
export function turnItems(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): AgentJournalRenderItem[] {
  return items.filter(
    (item) => item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === turnItemId
  )
}

/** The newest root assistant message of the turn, its text blocks joined; null when it wrote none. */
export function finalReply(items: readonly AgentJournalRenderItem[]): string | null {
  const message = items.findLast(
    (item) =>
      isRootAgentJournalItem(item) && item.body.kind === 'message' && item.body.role === 'assistant'
  )
  if (message?.body.kind !== 'message') {
    return null
  }
  const text = message.body.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
  return text.length > 0 ? text : null
}
