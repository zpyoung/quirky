import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import type {
  AgentJournalSnapshot,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session-turn-record'
import { agentTurnVerdict } from '../../shared/agent-turn-outcome'
import type { SessionReadChatResult } from '../../shared/plugins/session-chats'
import { turnClientMessageId } from '../avatar/avatar-turn-reading'

type ReadChat = Extract<SessionReadChatResult, { found: true }>
type TurnFacts = NonNullable<ReadChat['newestTurn']>

function turnOutcome(turn: AgentJournalTurnLifecycle): TurnFacts['outcome'] {
  if (turn.state === 'running') {
    return 'running'
  }
  switch (agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) })) {
    case 'success':
      return 'completed'
    case 'failure':
      return 'failed'
    case 'cancellation':
    case 'superseded':
    case 'interruption':
      return 'interrupted'
    // Also for a state that only a newer Quirky knows.
    default:
      return 'unknown'
  }
}

/** The newest turn of the chat's own agent, never of a subagent. */
export function newestTurn(
  { items, submissions }: AgentJournalSnapshot,
  messages: ReadonlyMap<string, string>
): {
  itemId: string
  facts: TurnFacts
} | null {
  const row = items.findLast(
    (item) => isRootAgentJournalItem(item) && readAgentJournalTurn(item.body) !== null
  )
  const turn = readAgentJournalTurn(row?.body)
  if (!row || !turn) {
    return null
  }
  const messageId = turnClientMessageId(turn, submissions)
  const { completedAt } = turn
  return {
    itemId: row.itemId,
    facts: {
      operationId: (messageId && messages.get(messageId)) ?? null,
      outcome: turnOutcome(turn),
      finishedAt:
        turn.state === 'running' || !completedAt ? null : new Date(completedAt).toISOString(),
      model: turn.model ?? null
    }
  }
}

/** The plugin's newest message, when Quirky gave it up before the agent had it. */
export function undeliveredMessage(
  { submissions }: AgentJournalSnapshot,
  messages: ReadonlyMap<string, string>
): ReadChat['undelivered'] {
  const newest = submissions.findLast(({ clientMessageId }) => messages.has(clientMessageId))
  const operationId = newest && messages.get(newest.clientMessageId)
  return newest?.dispatchState === 'rejected' && operationId
    ? {
        operationId,
        reason: (newest.reason || 'Quirky gave this message up.').slice(0, 1000)
      }
    : null
}
