import type { AgentJournalRenderItem } from '../agent-session-journal-types'
import type { AgentJournalDebateRoundItem } from './consult-journal-items'

const TITLE_MAX = 120

/** The four fields of a decision record, as Save as decision files it. */
export type DebateDecisionDraft = {
  title: string
  context: string
  decision: string
  consequences: string
}

/** The draft's own words, in the reader's language. */
export type DebateDecisionDraftWords = {
  context: (fields: { lead: string; peer: string; topic: string }) => string
  /** Heads the list of points still open. */
  openPoints: string
}

function messageText(item: AgentJournalRenderItem | undefined): string {
  if (item?.body.kind !== 'message') {
    return ''
  }
  return item.body.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n\n')
    .trim()
}

/**
 * What Save as decision prefills for a finished debate: the topic as title, who debated as context,
 * the lead's closing summary as the decision, and the points still open as consequences.
 */
export function debateDecisionDraft(
  round: AgentJournalDebateRoundItem,
  items: readonly AgentJournalRenderItem[],
  leadLabel: string,
  words: DebateDecisionDraftWords
): DebateDecisionDraft {
  const summary = items.find((item) => item.itemId === round.summaryItemId)
  // a revision re-appends its identity, so only an open point's newest write says whether it is open
  const newestPoints = new Map<string, AgentJournalRenderItem>()
  for (const item of items) {
    if (item.body.kind === 'open-point') {
      newestPoints.set(item.itemId, item)
    }
  }
  const open = [...newestPoints.values()].flatMap((item) =>
    item.body.kind === 'open-point' && item.body.state === 'open' ? [`- ${item.body.text}`] : []
  )
  const topic = round.topic.trim()
  return {
    title: topic.length > TITLE_MAX ? `${topic.slice(0, TITLE_MAX - 1)}…` : topic,
    context: words.context({ lead: leadLabel, peer: round.peerName, topic }),
    decision: messageText(summary),
    consequences: open.length === 0 ? '' : `${words.openPoints}\n${open.join('\n')}`
  }
}
