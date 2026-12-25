import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import { isRestartContinuationText } from '../../../shared/agent-session-restart-continuation'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import { isStructuredAgentSessionCommandTurnId } from '../../../shared/structured-agent-session-command-turn-identity'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'

type RequestTurn = { itemId: string; turn: AgentJournalTurnLifecycle }
/** `id` is the message's journal key. The turns are oldest first, and there is always one. */
export type RequestTurns = {
  id: string
  turns: RequestTurn[]
  /** The chat's turn before the first of them, whoever opened it. */
  before: AgentJournalTurnLifecycle | null
}

const continuesAfterRestart = (body: AgentJournalItemBody | null): boolean =>
  body?.kind === 'message' &&
  body.blocks.some((block) => block.type === 'text' && isRestartContinuationText(block.text))

/** Each message a person sent that opened a turn, oldest first, with the turns that worked on it.
 *  One of `operationIds` carries a correction, Quirky's own message after a restart asks to carry on,
 *  and a turn the agent opened itself carries nothing new, so all belong to the request before. A turn that only ran a command, `/compact` among them,
 *  belongs to none: its end says nothing of how the agent's run ended. */
export function userRequests(
  journal: Pick<TurnObserverJournal, 'visitItemsWithLinkage' | 'itemBody'>,
  operationIds: readonly string[]
): RequestTurns[] {
  const corrections = new Set(operationIds.map(agentJournalSubmissionKey))
  const requests: RequestTurns[] = []
  let before: AgentJournalTurnLifecycle | null = null
  journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
    const turn = isRootAgentJournalItem(attribution) ? readAgentJournalTurn(body) : null
    if (!turn) {
      return
    }
    const { startedBy, userItemId, commandOnly } = turn
    if (commandOnly || isStructuredAgentSessionCommandTurnId(turn.turnId)) {
      before = turn
      return
    }
    if (
      startedBy !== 'agent' &&
      userItemId !== undefined &&
      !corrections.has(userItemId) &&
      !continuesAfterRestart(journal.itemBody(userItemId))
    ) {
      requests.push({ id: userItemId, turns: [{ itemId, turn }], before })
    } else {
      requests.at(-1)?.turns.push({ itemId, turn })
    }
    before = turn
  })
  return requests
}
