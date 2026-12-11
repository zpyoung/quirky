import { agentJournalSubmissionKey } from '../agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../agent-session-journal-producer'
import type { AgentJournalRenderItem, AgentJournalSubmission } from '../agent-session-journal-types'

/** undefined while in flight; null when a settled submission has no reply we can speak. */
export function spokenNativeChatReply(
  clientMessageId: string,
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): string | null | undefined {
  const submission = submissions.find((entry) => entry.clientMessageId === clientMessageId)
  if (!submission) {
    return undefined
  }
  if (submission.dispatchState === 'rejected' || submission.recovered) {
    return null
  }
  if (submission.dispatchState !== 'accepted') {
    return undefined
  }
  const userItemId = agentJournalSubmissionKey(clientMessageId)
  const turn = items.find(
    (item) =>
      item.body.kind === 'turn' &&
      isRootAgentJournalItem(item) &&
      (item.body.userItemId === userItemId ||
        (submission.providerItemId !== null && item.body.userItemId === submission.providerItemId))
  )
  if (!turn || turn.body.kind !== 'turn' || turn.body.state === 'running') {
    return undefined
  }
  if (turn.recovered || turn.body.state !== 'completed' || turn.body.outcome !== 'success') {
    return null
  }
  // Never infer ownership from adjacency. Other senders and subagents can write between these rows.
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (
      item.turnScope?.kind !== 'turn' ||
      item.turnScope.turnItemId !== turn.itemId ||
      item.body.kind !== 'message' ||
      item.body.role !== 'assistant' ||
      !isRootAgentJournalItem(item)
    ) {
      continue
    }
    const words = item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
    const text = words.join('\n').trim()
    if (text) {
      return item.shortened || item.recovered ? null : text
    }
  }
  return null
}
