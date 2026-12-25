import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { segmentOfItem } from '../harness-switch/segment-attribution'
import { visualIdentity } from './structured-agent-session-visuals'

/** Whether the agent that would read an answer is no longer the one that asked: the chat moved to
 *  another harness, or a /clear took the question out of its context. */
export function isViewSuperseded(
  journal: Pick<AgentSessionJournal, 'snapshot' | 'context'>,
  record: AgentSessionRecord | null,
  viewId: string
): boolean {
  const itemId = agentJournalItemKey(visualIdentity(viewId))
  const { items } = journal.snapshot()
  const item = items.find((each) => each.itemId === itemId)
  if (!item || !record) {
    return false
  }
  const floor = journal.context.floor()
  return (
    (floor !== null && item.sequence <= floor.sequence) ||
    segmentOfItem(items, record, itemId)?.live === false
  )
}
