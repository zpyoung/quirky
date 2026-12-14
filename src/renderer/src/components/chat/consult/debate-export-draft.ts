import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalDebateRoundItem } from '../../../../../shared/consult/consult-journal-items'
import { debateExportDraft as draftDebateExport } from '../../../../../shared/consult/consult-debate-export-draft'
import { translate } from '@/i18n/i18n'
import type { DebateExportDraft } from './use-consult'

/** What A debate export prefills for a finished debate, in the app's language. */
export function debateExportDraft(
  round: AgentJournalDebateRoundItem,
  items: readonly AgentJournalRenderItem[],
  leadLabel: string
): DebateExportDraft {
  return draftDebateExport(round, items, leadLabel, {
    context: (fields) =>
      translate(
        'components.chat.consult.exportContextDraft',
        '{{lead}} and {{peer}} debated: {{topic}}',
        fields
      ),
    openPoints: translate('components.chat.consult.exportOpenPointsDraft', 'Still open:')
  })
}
