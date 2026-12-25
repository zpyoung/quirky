import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { compareAgentJournalItems } from './agent-session-journal-position'

/** What a workflow reader re-reads the host on. A workflow's one row keeps the place it started at,
 *  so a long chat's window does not hold it. A page that replaces the window makes a new object even
 *  when it holds no row, since steps it skipped are not reported; readers key on identity. */
export type StructuredAgentLatestWorkflow = {
  /** The newest workflow row this client received, loaded or not. */
  item: AgentJournalRenderItem | null
}

export const NO_STRUCTURED_AGENT_WORKFLOW: StructuredAgentLatestWorkflow = { item: null }

/** Folds rows into `latest`, returning it unchanged when they revise nothing it holds. */
export function foldStructuredAgentLatestWorkflow(
  latest: StructuredAgentLatestWorkflow,
  items: readonly AgentJournalRenderItem[],
  removedItemIds: readonly string[] = []
): StructuredAgentLatestWorkflow {
  let newest = latest.item && removedItemIds.includes(latest.item.itemId) ? null : latest.item
  for (const item of items) {
    if (item.body.kind !== 'plugin-workflow') {
      continue
    }
    const newer =
      item.itemId === newest?.itemId
        ? item.revision > newest.revision
        : newest === null || compareAgentJournalItems(item, newest) > 0
    if (newer) {
      newest = item
    }
  }
  return newest === latest.item ? latest : { item: newest }
}
