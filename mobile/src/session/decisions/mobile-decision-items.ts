import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import { readStoredViewInteraction } from '../../../../src/shared/view-spec/view-interaction-record'
import {
  isVisualItem,
  type VisualRenderItem
} from '../../../../src/shared/view-spec/visual-item-spec'

/** The decisions of a chat's journal, by the id of the row the transcript draws for each. A
 *  passive visual, or one asking in a way this build cannot read, is left to its text line. */
export function selectMobileDecisions(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlyMap<string, VisualRenderItem> {
  const rows = new Map<string, VisualRenderItem>()
  for (const item of items ?? []) {
    if (!isVisualItem(item)) {
      continue
    }
    if (readStoredViewInteraction(item.body.interaction)) {
      rows.set(item.itemId, item)
    } else {
      rows.delete(item.itemId)
    }
  }
  return rows
}
