// Peer cards, debate rounds and Open markers in the LEAD's journal. Each identity is one item,
// revised in place by re-appending it, and keeps the turn it was first written in.

import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity,
  type AgentJournalRenderItem,
  type AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import {
  debateRoundIdentity,
  openPointIdentity,
  peerCardIdentity,
  type AgentJournalDebateRoundItem,
  type AgentJournalOpenPointItem,
  type AgentJournalPeerCardItem
} from '../../../shared/consult/consult-journal-items'
import type { JournalItemAppendOptions } from '../agent-session-journal/journal-store-contracts'
import { runKeyedSerializedOperation } from '../../cli/keyed-promise-queue'

/** The part of a lead's journal consults read and write. */
export type ConsultJournal = {
  appendItem(
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    options: JournalItemAppendOptions
  ): Promise<unknown>
  snapshot(): { items: AgentJournalRenderItem[] }
  itemBody(itemId: string): AgentJournalItemBody | null | undefined
  runningTurn(): { item: { itemId: string } } | null
}

export type ConsultJournalWriterDeps = {
  journal: (leadSessionId: string) => Promise<ConsultJournal>
  fence: (leadSessionId: string) => number
}

export class ConsultJournalWriter {
  // Per lead, so a card's activity revision never lands after its final one.
  private readonly chains = new Map<string, Promise<void>>()

  constructor(private readonly deps: ConsultJournalWriterDeps) {}

  journal(leadSessionId: string): Promise<ConsultJournal> {
    return this.deps.journal(leadSessionId)
  }

  /** The lead's running turn, which a consult it started belongs to; the thread otherwise. */
  async leadTurnScope(leadSessionId: string): Promise<AgentJournalTurnScope> {
    const running = (await this.deps.journal(leadSessionId)).runningTurn()
    return running ? { kind: 'turn', turnItemId: running.item.itemId } : AGENT_JOURNAL_THREAD_SCOPE
  }

  writePeerCard(
    leadSessionId: string,
    { peerKey, ...card }: AgentJournalPeerCardItem & { peerKey: string },
    turnScope: AgentJournalTurnScope,
    /** Over for good: without its key a card offers neither Retry nor Start fresh. */
    { isOver = false }: { isOver?: boolean } = {}
  ): Promise<string> {
    return this.write(
      leadSessionId,
      peerCardIdentity(card.consultId, peerKey),
      isOver ? card : { ...card, peerKey },
      turnScope
    )
  }

  writeOpenPoint(
    leadSessionId: string,
    item: AgentJournalOpenPointItem,
    turnScope: AgentJournalTurnScope = AGENT_JOURNAL_THREAD_SCOPE
  ): Promise<string> {
    return this.write(leadSessionId, openPointIdentity(item.openPointId), item, turnScope)
  }

  writeDebateRound(
    leadSessionId: string,
    item: AgentJournalDebateRoundItem,
    turnScope: AgentJournalTurnScope = AGENT_JOURNAL_THREAD_SCOPE
  ): Promise<string> {
    return this.write(
      leadSessionId,
      debateRoundIdentity(item.debateId, item.round),
      item,
      turnScope
    )
  }

  /** Re-appends an item with a new body, keeping the turn it was written in. */
  async revise(leadSessionId: string, itemId: string, body: AgentJournalItemBody): Promise<void> {
    const journal = await this.deps.journal(leadSessionId)
    const current = journal.snapshot().items.find((item) => item.itemId === itemId)
    const identity = parseAgentJournalItemKey(itemId)
    if (!current || !identity) {
      return
    }
    await this.write(leadSessionId, identity, body, current.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE)
  }

  async readItem(leadSessionId: string, itemId: string): Promise<AgentJournalRenderItem | null> {
    const journal = await this.deps.journal(leadSessionId)
    return journal.snapshot().items.find((item) => item.itemId === itemId) ?? null
  }

  async peerCards(leadSessionId: string): Promise<AgentJournalPeerCardItem[]> {
    return (await this.items(leadSessionId)).flatMap(({ body }) =>
      body.kind === 'peer-card' ? [body] : []
    )
  }

  async openPoints(
    leadSessionId: string
  ): Promise<{ itemId: string; body: AgentJournalOpenPointItem }[]> {
    return (await this.items(leadSessionId)).flatMap(({ itemId, body }) =>
      body.kind === 'open-point' ? [{ itemId, body }] : []
    )
  }

  private async items(leadSessionId: string): Promise<AgentJournalRenderItem[]> {
    return (await this.deps.journal(leadSessionId)).snapshot().items
  }

  private write(
    leadSessionId: string,
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    turnScope: AgentJournalTurnScope
  ): Promise<string> {
    return runKeyedSerializedOperation(this.chains, leadSessionId, async () => {
      const journal = await this.deps.journal(leadSessionId)
      await journal.appendItem(identity, body, { fence: this.deps.fence(leadSessionId), turnScope })
      return agentJournalItemKey(identity)
    })
  }
}
