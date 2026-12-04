import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalDebateRoundItem } from '../../../../../shared/consult/consult-journal-items'
import { translate } from '@/i18n/i18n'
import type { DebateDecisionDraft } from './use-consult'

const TITLE_MAX = 120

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
  leadLabel: string
): DebateDecisionDraft {
  const summary = items.find((item) => item.itemId === round.summaryItemId)
  const open = items.flatMap((item) =>
    item.body.kind === 'open-point' && item.body.state === 'open' ? [`- ${item.body.text}`] : []
  )
  const topic = round.topic.trim()
  return {
    title: topic.length > TITLE_MAX ? `${topic.slice(0, TITLE_MAX - 1)}…` : topic,
    context: translate(
      'components.chat.consult.decisionContextDraft',
      '{{lead}} and {{peer}} debated: {{topic}}',
      { lead: leadLabel, peer: round.peerName, topic }
    ),
    decision: messageText(summary),
    consequences:
      open.length === 0
        ? ''
        : `${translate('components.chat.consult.decisionOpenPoints', 'Still open:')}\n${open.join('\n')}`
  }
}
