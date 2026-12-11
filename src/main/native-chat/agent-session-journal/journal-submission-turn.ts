import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import { journalItemExecutionFence } from './journal-item-provenance'
import type { JournalReducerState } from './journal-reducer'

/** A steer names its existing turn; an opener must be named by its generation's root turn. */
export function journalTurnForSubmission(
  state: Pick<JournalReducerState, 'items' | 'submissions' | 'itemFences' | 'itemExecutionOwners'>,
  clientMessageId: string
): { turnId: string; turnItemId: string } | null {
  const submission = state.submissions.get(clientMessageId)
  const messageId = agentJournalSubmissionKey(clientMessageId)
  const message = state.items.get(messageId)
  if (
    submission?.dispatchState !== 'accepted' ||
    message?.body.kind !== 'message' ||
    message.body.role !== 'user'
  ) {
    return null
  }

  const turnOf = (item: AgentJournalRenderItem | undefined) =>
    item &&
    isRootAgentJournalItem(item) &&
    journalItemExecutionFence(state, item.itemId) === submission.fence
      ? readAgentJournalTurn(item.body)
      : null

  const scope = message.turnScope
  if (scope?.kind === 'turn') {
    const turn = turnOf(state.items.get(scope.turnItemId))
    return turn ? { turnId: turn.turnId, turnItemId: scope.turnItemId } : null
  }
  let matched: { turnId: string; turnItemId: string } | null = null
  for (const item of state.items.values()) {
    const turn = turnOf(item)
    if (
      turn?.userItemId &&
      (turn.userItemId === messageId || turn.userItemId === submission.providerItemId)
    ) {
      if (matched !== null) {
        return null
      }
      matched = { turnId: turn.turnId, turnItemId: item.itemId }
    }
  }
  return matched
}
