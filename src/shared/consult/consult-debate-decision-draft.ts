import type { AgentJournalRenderItem } from '../agent-session-journal-types'
import type { AgentJournalDebateRoundItem } from './consult-journal-items'

import type { DebateDestination } from '../rpc-contract/consult-params'

const TITLE_MAX = 120

export function destinationTitle(destination: DebateDestination, locale: string): string {
  const language = locale.split(/[-_]/)[0]?.toLowerCase()
  return (
    Object.entries(destination.translations ?? {}).find(([code]) => code === language)?.[1] ??
    destination.title
  )
}

export function debateExportPayload(
  debateId: string,
  destination: DebateDestination,
  draft: DebateDecisionDraft
) {
  const { pluginKey, projectKey, generation } = destination
  return { debateId, destination: { pluginKey, projectKey, generation }, ...draft }
}

export type DebateDecisionDraft = {
  title: string
  context: string
  summary: string
  openPoints: string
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

// Only the editable fields are included in an export.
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
    summary: messageText(summary),
    openPoints: open.length === 0 ? '' : `${words.openPoints}\n${open.join('\n')}`
  }
}
