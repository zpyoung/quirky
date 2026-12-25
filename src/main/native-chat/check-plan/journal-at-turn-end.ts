// A journal split at one turn. The next request can begin before the turn that just ended is
// judged, and what it does must not be taken for that turn's own.

import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type { JournalItemLinkageVisitor } from '../agent-session-journal/journal-store-contracts'
import type { TurnObserverJournal } from '../agent-session-wire/structured-agent-session-turn-observer'

export type JournalRows = Pick<TurnObserverJournal, 'visitItemsWithLinkage' | 'itemBody'>

function visitBesideTurn(
  journal: JournalRows,
  turnItemId: string,
  visit: (isLater: boolean, ...row: Parameters<JournalItemLinkageVisitor>) => void
): void {
  const laterTurns = new Set<string>()
  let isPast = false
  journal.visitItemsWithLinkage((itemId, sequence, body, attribution) => {
    if (isPast && isRootAgentJournalItem(attribution) && readAgentJournalTurn(body)) {
      laterTurns.add(itemId)
    }
    const scope = attribution.turnScope
    const isLater =
      laterTurns.has(itemId) || (scope?.kind === 'turn' && laterTurns.has(scope.turnItemId))
    isPast ||= itemId === turnItemId
    visit(isLater, itemId, sequence, body, attribution)
  })
}

/** The journal without the turns that came after `turnItemId`, or with it `null`, all of it. */
export function journalAtTurnEnd(journal: JournalRows, turnItemId: string | null): JournalRows {
  return turnItemId === null
    ? journal
    : {
        itemBody: (itemId) => journal.itemBody(itemId),
        visitItemsWithLinkage: (visit) =>
          visitBesideTurn(journal, turnItemId, (isLater, ...row) => {
            if (!isLater) {
              visit(...row)
            }
          })
      }
}

/** Every call the turns after `turnItemId` have made so far. */
export function callsAfterTurn(journal: JournalRows, turnItemId: string): Set<string> {
  const calls = new Set<string>()
  visitBesideTurn(journal, turnItemId, (isLater, itemId, _sequence, body) => {
    if (isLater && body.kind === 'tool-call') {
      calls.add(itemId)
    }
  })
  return calls
}
