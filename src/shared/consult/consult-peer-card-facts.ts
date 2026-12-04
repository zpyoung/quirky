// What a peer card shows that every client reads the same way. Pure: no platform imports.

import type { AgentJournalPeerCardItem } from './consult-journal-items'
import { adHocPeerKey, adHocPeerName } from './consult-saved-peer'

/**
 * The key Retry, Stop and Start fresh name for a card's peer. A card an older host wrote carries
 * none; an ad hoc peer's key is rebuilt from its snapshot, and a saved peer's can't be, so null.
 */
export function peerCardPeerKey(
  card: Pick<AgentJournalPeerCardItem, 'peerKey' | 'peer'>
): string | null {
  if (card.peerKey !== undefined) {
    return card.peerKey
  }
  const { agent, model, name } = card.peer
  return name === adHocPeerName(agent, model) ? adHocPeerKey(agent, model) : null
}

/** The short model name the card header shows: the part after the last `/` or `:`. */
export function shortModelName(model: string): string {
  const cut = Math.max(model.lastIndexOf('/'), model.lastIndexOf(':'))
  return cut === -1 ? model : model.slice(cut + 1)
}
