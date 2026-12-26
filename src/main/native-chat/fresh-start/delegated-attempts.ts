// What the tasks a request handed to specialists leave a fresh start: how they ended, what they
// cost and which sessions they were. What they answered stays on their cards in the earlier chat.

import { parseAgentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import { MICROS_PER_USD } from '../../../shared/agent-session-spend'
import type { AgentJournalPeerCardItem } from '../../../shared/consult/consult-journal-items'
import { isDelegatedPeerKey } from '../../../shared/delegation/delegated-task'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { RequestTurns } from '../check-plan/user-requests'

type DelegatedAttempts = {
  sessions: string[]
  facts: string[]
  /** Null when nobody knows what one of them cost. */
  costMicros: number | null
}

/** The part of a card's journal key that names its peer. A card that is over doesn't say it. */
function peerKeyOf(itemId: string, { consultId }: AgentJournalPeerCardItem): string | undefined {
  const identity = parseAgentJournalItemKey(itemId)
  const start = `consult:${consultId}:`
  return identity?.provider === 'quirky' && identity.clientMessageId.startsWith(start)
    ? identity.clientMessageId.slice(start.length)
    : undefined
}

function costOf({ usage, failure }: AgentJournalPeerCardItem): number | null {
  if (usage?.costUsd != null) {
    return Math.round(usage.costUsd * MICROS_PER_USD)
  }
  return failure?.reason === 'unavailable' ? 0 : null
}

/** Whether an entry of the chat holds what a specialist answered. */
export const isSpecialistAnswer = (itemId: string, body: AgentJournalItemBody): boolean =>
  body.kind === 'peer-card' && body.reply !== null && isDelegatedPeerKey(peerKeyOf(itemId, body))

export function delegatedAttempts(
  journal: Pick<AgentSessionJournal, 'visitItemsWithLinkage'>,
  { turns }: Pick<RequestTurns, 'turns'>
): DelegatedAttempts {
  const own = new Set(turns.map(({ itemId }) => itemId))
  const cards: AgentJournalPeerCardItem[] = []
  journal.visitItemsWithLinkage((itemId, _sequence, body, { turnScope }) => {
    if (
      body.kind === 'peer-card' &&
      turnScope?.kind === 'turn' &&
      own.has(turnScope.turnItemId) &&
      isDelegatedPeerKey(peerKeyOf(itemId, body))
    ) {
      cards.push(body)
    }
  })
  const answered = cards.filter(({ state }) => state === 'replied').length
  const costs = cards.map(costOf)
  return {
    sessions: cards.flatMap(({ peerSessionId }) =>
      isDelegatedPeerKey(peerSessionId) ? [] : [peerSessionId]
    ),
    facts:
      cards.length === 0
        ? []
        : [
            `It handed ${cards.length} ${cards.length === 1 ? 'task' : 'tasks'} to specialists, and ${answered} answered. Nothing they wrote is passed on.`
          ],
    costMicros: costs.reduce<number | null>(
      (total, cost) => (total === null || cost === null ? null : total + cost),
      0
    )
  }
}
