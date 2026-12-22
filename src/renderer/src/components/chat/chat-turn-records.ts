import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session-journal-types'
import { agentTurnVerdict } from '../../../../shared/agent-turn-outcome'
import type { ChatTurn, ChatTurnEnd } from './chat-turns'

/** A turn record met while reading the journal, and the drawn turn open at that point. */
export type TurnRecord<D> = {
  itemId: string
  record: AgentJournalTurnLifecycle
  fallback: D | undefined
}

/**
 * A message sent while the agent ran a turn of its own is answered after that turn, so its drawn
 * turn moves behind it once the answering turn opens.
 */
export function moveAfterAgentTurn<D extends { turn: ChatTurn }>(
  drafts: D[],
  record: AgentJournalTurnLifecycle,
  draftByUserItem: ReadonlyMap<string, D>
): void {
  const waiting = record.userItemId ? draftByUserItem.get(record.userItemId) : undefined
  if (waiting && drafts.at(-1)?.turn.startedByAgent) {
    drafts.splice(drafts.indexOf(waiting), 1)
    drafts.push(waiting)
  }
}

function endOf(record: AgentJournalTurnLifecycle): ChatTurnEnd | null {
  if (record.state === 'running') {
    return null
  }
  const verdict = agentTurnVerdict({ state: record.state, outcome: record.outcome ?? null })
  const start = record.startedAt ?? record.requestedAt
  const durationMs =
    record.durationMs ??
    (record.completedAt !== undefined && start !== undefined
      ? Math.max(0, record.completedAt - start)
      : undefined)
  const state: ChatTurnEnd['state'] =
    verdict === 'interruption' || verdict === 'unconfirmed'
      ? 'interrupted'
      : verdict === 'failure'
        ? 'failed'
        : verdict === 'cancellation' || verdict === 'superseded'
          ? 'stopped'
          : 'done'
  return { state, ...(durationMs === undefined ? {} : { durationMs }) }
}

/** Writes each record's ending onto its drawn turn, and returns those turns by record item. */
export function closeTurnsFromRecords<D extends { turn: ChatTurn }>(
  records: readonly TurnRecord<D>[],
  draftByUserItem: ReadonlyMap<string, D>
): Map<string, D> {
  const draftByTurnItem = new Map<string, D>()
  for (const { itemId, record, fallback } of records) {
    const draft =
      (record.userItemId ? draftByUserItem.get(record.userItemId) : undefined) ?? fallback
    if (draft) {
      draftByTurnItem.set(itemId, draft)
      draft.turn.end = endOf(record)
      draft.turn.recordRunning = record.state === 'running'
      draft.turn.turnId = record.turnId
      draft.turn.startedAt = record.startedAt ?? record.requestedAt ?? draft.turn.at
    }
  }
  return draftByTurnItem
}
