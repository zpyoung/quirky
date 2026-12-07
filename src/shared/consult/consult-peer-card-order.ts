// The order a consult's peer cards read in, shared by desktop and phone so both stack a fan-out the
// same way. Pure: no platform imports.

import type { AgentJournalPeerCardItem } from './consult-journal-items'

/** What ordering reads of one peer card's journal item. */
export type PeerCardOrderItem = {
  body: Pick<AgentJournalPeerCardItem, 'consultId' | 'state' | 'finishedAt' | 'askedBy' | 'debate'>
  observedAt: number
  sequence: number
}

function finishedAtOf(card: PeerCardOrderItem): number | null {
  const { state, finishedAt } = card.body
  return state === 'running' ? null : (finishedAt ?? card.observedAt)
}

/** Finished cards first, by when they finished, then running cards in the order they started. */
export function comparePeerCardsByFinish(a: PeerCardOrderItem, b: PeerCardOrderItem): number {
  const finishedA = finishedAtOf(a)
  const finishedB = finishedAtOf(b)
  if (finishedA === null || finishedB === null) {
    return finishedA === finishedB ? 0 : finishedA === null ? 1 : -1
  }
  return finishedA - finishedB
}

/**
 * Restacks each consult's cards so fan-out replies read in the order they landed. The host appends
 * a card when its peer starts, so the cards trade places among the slots they already hold and every
 * other entry keeps its position. `cardOf` names the peer card an entry draws, or null for any other.
 */
export function stackPeerCardsInFinishOrder<T>(
  entries: T[],
  cardOf: (entry: T) => PeerCardOrderItem | null
): void {
  const slotsByConsult = new Map<string, number[]>()
  entries.forEach((entry, index) => {
    const card = cardOf(entry)
    if (card) {
      const { consultId } = card.body
      slotsByConsult.set(consultId, [...(slotsByConsult.get(consultId) ?? []), index])
    }
  })
  for (const slots of slotsByConsult.values()) {
    const ordered = slots
      .flatMap((slot) => {
        const entry = entries[slot]
        const card = entry === undefined ? null : cardOf(entry)
        return entry !== undefined && card ? [{ entry, card }] : []
      })
      .sort((a, b) => comparePeerCardsByFinish(a.card, b.card))
    ordered.forEach(({ entry }, index) => {
      const slot = slots[index]
      if (slot !== undefined) {
        entries[slot] = entry
      }
    })
  }
}

/**
 * The last card of each owner's consult that waits on the owner: none of its peers still running,
 * at least one failed, and no owner message or lead turn since `lastLeadSequence`, which is where
 * the lead turn it held back would have gone. Only that card offers Continue to lead.
 */
export function pausedOwnerConsultCards<T>(
  cards: readonly T[],
  cardOf: (entry: T) => PeerCardOrderItem,
  lastLeadSequence: number
): T[] {
  const byConsult = new Map<string, T[]>()
  for (const entry of cards) {
    const { consultId, askedBy, debate } = cardOf(entry).body
    if (askedBy === 'owner' && debate === null) {
      byConsult.set(consultId, [...(byConsult.get(consultId) ?? []), entry])
    }
  }
  const paused: T[] = []
  for (const group of byConsult.values()) {
    const states = group.map((entry) => cardOf(entry).body.state)
    const newest = Math.max(...group.map((entry) => cardOf(entry).sequence))
    const last = [...group].sort((a, b) => comparePeerCardsByFinish(cardOf(a), cardOf(b))).at(-1)
    if (
      last !== undefined &&
      !states.includes('running') &&
      states.includes('failed') &&
      newest > lastLeadSequence
    ) {
      paused.push(last)
    }
  }
  return paused
}
