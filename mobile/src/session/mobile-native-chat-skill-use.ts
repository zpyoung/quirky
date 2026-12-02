import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { AgentJournalSkillUseItem } from '../../../src/shared/agent-session-skill-use-item'

/** Every `skill-use` row in the journal, by the id of the message the transcript draws for it. */
export function selectMobileSkillUses(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlyMap<string, AgentJournalSkillUseItem> {
  const uses = new Map<string, AgentJournalSkillUseItem>()
  for (const item of items ?? []) {
    if (item.body.kind === 'skill-use') {
      uses.set(item.itemId, item.body)
    }
  }
  return uses
}
