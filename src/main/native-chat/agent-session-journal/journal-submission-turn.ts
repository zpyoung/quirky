import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type { JournalReducerState } from './journal-reducer'

/** A steer names its existing turn; an opener must be named by a root turn record. */
export function journalTurnIdForSubmission(
  { aliases, items }: Pick<JournalReducerState, 'aliases' | 'items'>,
  clientMessageId: string
): string | null {
  const messageId = agentJournalSubmissionKey(clientMessageId)
  const message = items.get(messageId)
  if (!message) {
    return null
  }
  const scope = message.turnScope
  if (scope?.kind === 'turn') {
    const item = items.get(scope.turnItemId)
    return item && isRootAgentJournalItem(item)
      ? (readAgentJournalTurn(item.body)?.turnId ?? null)
      : null
  }
  for (const item of items.values()) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (turn?.userItemId && (aliases.get(turn.userItemId) ?? turn.userItemId) === messageId) {
      return turn.turnId
    }
  }
  return null
}
