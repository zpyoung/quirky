import {
  pausedOwnerConsultCards,
  stackPeerCardsInFinishOrder as stackEntriesInFinishOrder
} from '../../../../shared/consult/consult-peer-card-order'
import type { ChatBlock } from './chat-turns'

type PeerCardBlock = Extract<ChatBlock, { type: 'peer-card' }>

/** Restacks each consult's cards in a turn's blocks in finish order; other blocks keep their place. */
export function stackPeerCardsInFinishOrder(blocks: ChatBlock[]): void {
  stackEntriesInFinishOrder(blocks, (block) => (block.type === 'peer-card' ? block.item : null))
}

/** Marks the one card of each paused owner's consult that offers Continue to lead. */
export function markPausedOwnerConsults(
  cards: readonly PeerCardBlock[],
  lastLeadSequence: number
): void {
  for (const card of pausedOwnerConsultCards(cards, (block) => block.item, lastLeadSequence)) {
    card.continueToLead = true
  }
}
