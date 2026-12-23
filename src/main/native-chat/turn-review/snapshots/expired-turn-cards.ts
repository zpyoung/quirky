import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import {
  turnChangesExpired,
  turnChangesIdentity
} from '../../agent-session-timeline/turn-changes-item'

export type ExpiredTurnCardsJournal = Pick<
  AgentSessionJournal,
  'item' | 'itemBody' | 'appendResolvedItem'
>

/**
 * Writes on each of these turns' cards that its changes are no longer kept. A card keeps its place
 * and the chat's last activity, so nothing reads the write as news. Throws when a write fails.
 */
export async function markTurnCardsExpired(
  journal: ExpiredTurnCardsJournal,
  fence: number,
  turnIds: readonly string[]
): Promise<void> {
  for (const turnId of turnIds) {
    const identity = turnChangesIdentity(turnId)
    const itemId = agentJournalItemKey(identity)
    const expired = () => {
      const body = journal.itemBody(itemId)
      return body?.kind === 'turn-changes' ? turnChangesExpired(body) : null
    }
    const item = journal.item(itemId)
    if (!item || !expired()) {
      continue
    }
    // read again at the write's own turn, so a revert recorded meanwhile is kept
    await journal.appendResolvedItem(
      () => {
        const body = expired()
        return body ? { identity, body } : null
      },
      {
        fence,
        turnScope: item.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE,
        observedAt: item.observedAt
      }
    )
  }
}
