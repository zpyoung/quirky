import type { AgentJournalPeerCardItem } from '../../../../shared/consult/consult-journal-items'

/**
 * The turn each owner `@@` consult draws in. The host journals the owner's words only once every
 * peer replied, after the cards, so the first card opens the turn and those words, when they
 * arrive as the newest turn's message, join it instead of opening another.
 */
export class OwnerConsultTurns<T> {
  private readonly byConsult = new Map<string, T>()
  private readonly awaitingWords = new Map<T, string>()

  /** Whether a card belongs to an owner's consult rather than to the lead's or a debate's. */
  static owns(card: Pick<AgentJournalPeerCardItem, 'askedBy' | 'debate'>): boolean {
    return card.askedBy === 'owner' && card.debate === null
  }

  /** The consult's turn, opened by `open` at its first card. */
  turnFor(card: Pick<AgentJournalPeerCardItem, 'consultId' | 'brief'>, open: () => T): T {
    const held = this.byConsult.get(card.consultId)
    if (held !== undefined) {
      return held
    }
    const turn = open()
    this.byConsult.set(card.consultId, turn)
    this.awaitingWords.set(turn, card.brief)
    return turn
  }

  /** `newest` when it is a consult's turn still waiting on exactly these words, else null. */
  claim(newest: T | undefined, words: string): T | null {
    if (newest === undefined || this.awaitingWords.get(newest) !== words) {
      return null
    }
    this.awaitingWords.delete(newest)
    return newest
  }
}
