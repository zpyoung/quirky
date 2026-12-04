import type { ChatBlock } from './chat-turns'

type PeerCardBlock = Extract<ChatBlock, { type: 'peer-card' }>

/** Finished cards first, by when they finished, then running cards in the order they started. */
function byFinishOrder(a: PeerCardBlock, b: PeerCardBlock): number {
  const finishedA = finishedAtOf(a)
  const finishedB = finishedAtOf(b)
  if (finishedA === null || finishedB === null) {
    return finishedA === finishedB ? 0 : finishedA === null ? 1 : -1
  }
  return finishedA - finishedB
}

function finishedAtOf(card: PeerCardBlock): number | null {
  const { state, finishedAt } = card.item.body
  return state === 'running' ? null : (finishedAt ?? card.item.observedAt)
}

/**
 * Restacks each consult's cards so fan-out replies read in the order they landed. The host appends
 * a card when its peer starts, so the cards trade places among the slots they already hold and every
 * other block keeps its position.
 */
export function stackPeerCardsInFinishOrder(blocks: ChatBlock[]): void {
  const slotsByConsult = new Map<string, number[]>()
  blocks.forEach((block, index) => {
    if (block.type === 'peer-card') {
      const { consultId } = block.item.body
      slotsByConsult.set(consultId, [...(slotsByConsult.get(consultId) ?? []), index])
    }
  })
  for (const slots of slotsByConsult.values()) {
    const ordered = slots
      .map((slot) => blocks[slot])
      .filter((block): block is PeerCardBlock => block?.type === 'peer-card')
      .sort(byFinishOrder)
    ordered.forEach((card, index) => {
      const slot = slots[index]
      if (slot !== undefined) {
        blocks[slot] = card
      }
    })
  }
}

/**
 * Marks the last card of each owner's consult that waits on the owner: none of its peers still
 * running, at least one failed, and no owner message or lead turn since, which is where the lead
 * turn it held back would have gone. Only that card offers Continue to lead.
 */
export function markPausedOwnerConsults(
  cards: readonly PeerCardBlock[],
  lastLeadSequence: number
): void {
  const byConsult = new Map<string, PeerCardBlock[]>()
  for (const card of cards) {
    const { consultId, askedBy, debate } = card.item.body
    if (askedBy === 'owner' && debate === null) {
      byConsult.set(consultId, [...(byConsult.get(consultId) ?? []), card])
    }
  }
  for (const group of byConsult.values()) {
    const states = group.map((card) => card.item.body.state)
    const newest = Math.max(...group.map((card) => card.item.sequence))
    const last = group.toSorted(byFinishOrder).at(-1)
    if (
      last &&
      !states.includes('running') &&
      states.includes('failed') &&
      newest > lastLeadSequence
    ) {
      last.continueToLead = true
    }
  }
}
