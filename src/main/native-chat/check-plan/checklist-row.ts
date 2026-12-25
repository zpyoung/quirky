// The one journal row a turn's checklist is kept in.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import {
  verificationChecklistBody,
  type VerificationChecklist
} from '../../../shared/verification-checklist'
import type { CheckPlanJournal } from './check-corrections'

export type ChecklistTurn = { turnId: string; itemId: string }

function identityOf(turnId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `verification-checks:${turnId}` }
}

export async function appendChecklistRow(
  journal: CheckPlanJournal,
  { turnId, itemId }: ChecklistTurn,
  checklist: VerificationChecklist,
  fence: number
): Promise<void> {
  await journal.appendItem(identityOf(turnId), verificationChecklistBody(checklist), {
    fence,
    turnScope:
      journal.itemBody(itemId) === null
        ? AGENT_JOURNAL_THREAD_SCOPE
        : { kind: 'turn', turnItemId: itemId }
  })
}
