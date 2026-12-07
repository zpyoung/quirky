import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalDebateRoundItem } from '../../../../../shared/consult/consult-journal-items'
import { debateDecisionDraft as draftDebateDecision } from '../../../../../shared/consult/consult-debate-decision-draft'
import { translate } from '@/i18n/i18n'
import type { DebateDecisionDraft } from './use-consult'

/** What Save as decision prefills for a finished debate, in the app's language. */
export function debateDecisionDraft(
  round: AgentJournalDebateRoundItem,
  items: readonly AgentJournalRenderItem[],
  leadLabel: string
): DebateDecisionDraft {
  return draftDebateDecision(round, items, leadLabel, {
    context: (fields) =>
      translate(
        'components.chat.consult.decisionContextDraft',
        '{{lead}} and {{peer}} debated: {{topic}}',
        fields
      ),
    openPoints: translate('components.chat.consult.decisionOpenPoints', 'Still open:')
  })
}
