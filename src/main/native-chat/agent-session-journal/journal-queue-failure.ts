import { isAgentSessionContextClear } from '../../../shared/agent-session-context-clear'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session-turn-record'
import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'

type QueueTurn = { item: AgentJournalRenderItem; failedAt: number }

const NO_ITEMS: ReadonlyMap<string, AgentJournalRenderItem> = new Map()
/** A failure is anchored at settlement, not when its turn opened or its status was revised. */
export class JournalQueueFailure {
  private clear: AgentJournalRenderItem | null = null
  private turn: QueueTurn | null = null

  get failedAt(): number {
    return (this.turn?.item.sequence ?? 0) > (this.clear?.sequence ?? 0)
      ? (this.turn?.failedAt ?? 0)
      : 0
  }

  observe(
    item: AgentJournalRenderItem,
    items: ReadonlyMap<string, AgentJournalRenderItem>,
    writtenAt: number
  ): void {
    if (!isRootAgentJournalItem(item)) {
      return
    }
    if (isAgentSessionContextClear(item.body)) {
      if (!this.clear || noEarlier(item, this.clear)) {
        this.clear = item
      }
      return
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn || turn.turnId.startsWith('compact:')) {
      this.remove(item.itemId, items, writtenAt)
      return
    }
    if (!this.turn || noEarlier(item, this.turn.item)) {
      const failed = readAgentJournalTurnOutcome(turn) === 'failure'
      const previous = this.turn?.item.itemId === item.itemId ? this.turn.failedAt : 0
      this.turn = { item, failedAt: failed ? previous || writtenAt : 0 }
    }
  }

  remove(
    itemId: string,
    items: ReadonlyMap<string, AgentJournalRenderItem>,
    writtenAt: number
  ): void {
    const clearRemoved = this.clear?.itemId === itemId
    const turnRemoved = this.turn?.item.itemId === itemId
    if (!clearRemoved && !turnRemoved) {
      return
    }
    this.clear = null
    this.turn = null
    for (const item of items.values()) {
      this.observe(item, NO_ITEMS, writtenAt)
    }
  }
}

function noEarlier(item: AgentJournalRenderItem, previous: AgentJournalRenderItem): boolean {
  return (
    item.sequence > previous.sequence ||
    (item.sequence === previous.sequence &&
      (item.sequenceIndex ?? 0) >= (previous.sequenceIndex ?? 0))
  )
}
