import type {
  AgentJournalItemBody,
  AgentJournalItemIdentity,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import type { AgentJournalSkillUseItem } from '../../../shared/agent-session-skill-use-item'

/** What an adapter's tool-call append becomes: keep the row or not, and the `skill-use` item
 *  that goes with it. */
export type ToolCallSkillUse = {
  keepOriginal: boolean
  add?: { identity: AgentJournalItemIdentity; body: AgentJournalSkillUseItem }
}

export type StructuredAgentSessionToolCallObserver = (
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  turnScope: AgentJournalTurnScope
) => ToolCallSkillUse
