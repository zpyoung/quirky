import { isRootAgentJournalItem } from '../../../src/shared/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../src/shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../src/shared/agent-session-turn-record'
import {
  pausedOwnerConsultCards,
  stackPeerCardsInFinishOrder
} from '../../../src/shared/consult/consult-peer-card-order'

export type ConsultItemOf<K extends AgentJournalItemBody['kind']> = AgentJournalRenderItem & {
  body: Extract<AgentJournalItemBody, { kind: K }>
}

/** What one consult row draws in the place the transcript gave it. */
export type MobileConsultRow =
  | {
      kind: 'peer-card'
      item: ConsultItemOf<'peer-card'>
      /** This card is where a paused owner's consult offers Continue to lead. */
      continueToLead: boolean
    }
  | {
      kind: 'debate-round'
      item: ConsultItemOf<'debate-round'>
      /** The debate's newest round, which carries its controls. */
      latest: boolean
    }
  | { kind: 'open-point'; item: ConsultItemOf<'open-point'> }

function isKind<K extends AgentJournalItemBody['kind']>(
  item: AgentJournalRenderItem,
  kind: K
): item is ConsultItemOf<K> {
  return item.body.kind === kind
}

/**
 * The consult rows of a chat's journal, by the id of the row the transcript draws for each, read
 * by desktop's rules. A consult's cards trade places among the rows they hold so a fan-out reads in
 * finish order; the last card of an owner's consult paused on a failure offers Continue to lead; a
 * debate's newest round carries its controls.
 */
export function selectMobileConsultRows(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlyMap<string, MobileConsultRow> {
  // a revision re-appends its identity: the newest write draws where the first one did
  const newest = new Map<string, AgentJournalRenderItem>()
  let lastLeadSequence = -1
  for (const item of items ?? []) {
    const { body } = item
    if (body.kind === 'peer-card' || body.kind === 'debate-round' || body.kind === 'open-point') {
      newest.set(item.itemId, item)
    } else if (
      isRootAgentJournalItem(item) &&
      ((body.kind === 'message' && body.role === 'user') || readAgentJournalTurn(body) !== null)
    ) {
      lastLeadSequence = Math.max(lastLeadSequence, item.sequence)
    }
  }
  const rows = new Map<string, MobileConsultRow>()
  const cards: ConsultItemOf<'peer-card'>[] = []
  const latestRound = new Map<string, string>()
  for (const [rowId, item] of newest) {
    if (isKind(item, 'peer-card')) {
      cards.push(item)
    } else if (isKind(item, 'debate-round')) {
      rows.set(rowId, { kind: 'debate-round', item, latest: false })
      latestRound.set(item.body.debateId, rowId)
    } else if (isKind(item, 'open-point')) {
      rows.set(rowId, { kind: 'open-point', item })
    }
  }
  for (const rowId of latestRound.values()) {
    const row = rows.get(rowId)
    if (row?.kind === 'debate-round') {
      rows.set(rowId, { ...row, latest: true })
    }
  }
  const slots = cards.map((card) => card.itemId)
  const stacked = [...cards]
  stackPeerCardsInFinishOrder(stacked, (card) => card)
  const paused = new Set(
    pausedOwnerConsultCards(cards, (card) => card, lastLeadSequence).map((card) => card.itemId)
  )
  stacked.forEach((item, index) => {
    const slot = slots[index]
    if (slot !== undefined) {
      rows.set(slot, { kind: 'peer-card', item, continueToLead: paused.has(item.itemId) })
    }
  })
  return rows
}

/** The newest round of a debate that still runs, which the controls above the composer act on. */
export function liveMobileDebateRound(
  rows: ReadonlyMap<string, MobileConsultRow>
): ConsultItemOf<'debate-round'> | null {
  let live: ConsultItemOf<'debate-round'> | null = null
  for (const row of rows.values()) {
    if (row.kind === 'debate-round' && row.latest) {
      const { state } = row.item.body
      live = state === 'running' || state === 'wrapping-up' || state === 'paused' ? row.item : live
    }
  }
  return live
}
