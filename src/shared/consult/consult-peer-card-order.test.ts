import { describe, expect, it } from 'vitest'
import {
  pausedOwnerConsultCards,
  stackPeerCardsInFinishOrder,
  type PeerCardOrderItem
} from './consult-peer-card-order'

type Entry = { id: string; card: (PeerCardOrderItem & { id: string }) | null }

function card(id: string, sequence: number, body: Partial<PeerCardOrderItem['body']> = {}): Entry {
  return {
    id,
    card: {
      id,
      sequence,
      observedAt: sequence,
      body: {
        consultId: 'c1',
        state: 'replied',
        finishedAt: null,
        askedBy: 'owner',
        debate: null,
        ...body
      }
    }
  }
}

const other = (id: string): Entry => ({ id, card: null })

describe('stackPeerCardsInFinishOrder', () => {
  it('swaps cards among their own slots: finished by finish time, running after in start order', () => {
    const entries = [
      card('a', 1, { state: 'running' }),
      other('prose'),
      card('b', 2, { finishedAt: 50 }),
      card('c', 3, { state: 'running' }),
      card('d', 4, { finishedAt: 20 }),
      card('x', 5, { consultId: 'c2', finishedAt: 1 })
    ]

    stackPeerCardsInFinishOrder(entries, (entry) => entry.card)

    expect(entries.map((entry) => entry.id)).toEqual(['d', 'prose', 'b', 'a', 'c', 'x'])
  })
})

describe('pausedOwnerConsultCards', () => {
  const ids = (entries: Entry[], lastLead: number): string[] =>
    pausedOwnerConsultCards(
      entries.flatMap((entry) => (entry.card ? [entry.card] : [])),
      (entry) => entry,
      lastLead
    ).map((entry) => entry.id)

  it('names the last-finished card of a settled owner consult with a failure', () => {
    const entries = [
      card('a', 1, { state: 'failed', finishedAt: 30 }),
      card('b', 2, { finishedAt: 10 })
    ]
    expect(ids(entries, 0)).toEqual(['a'])
  })

  it('names none while a peer runs, without a failure, once the lead moved on, or for the lead', () => {
    expect(ids([card('a', 1, { state: 'failed' }), card('b', 2, { state: 'running' })], 0)).toEqual(
      []
    )
    expect(ids([card('a', 1), card('b', 2)], 0)).toEqual([])
    expect(ids([card('a', 1, { state: 'failed' })], 5)).toEqual([])
    expect(ids([card('a', 1, { state: 'failed', askedBy: 'lead' })], 0)).toEqual([])
  })
})
