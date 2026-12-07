// Follows a ping held as a queued card in its target chat until the card leaves the queue, so the
// sender's outgoing item can say whether the ping was delivered or deleted unsent.

import type { QueuedMessageState } from '../../native-chat/agent-session-journal/queued-message-table'

/** What became of a queued ping: handed to the agent, or withdrawn from the queue unsent. */
export type AgentMentionQueuedFate = 'accepted' | 'undelivered'

export type AgentMentionQueuedRowsSource = {
  observeQueuedMessages(
    observer: (
      sessionId: string,
      rows: readonly { messageId: string; state: QueuedMessageState }[]
    ) => void
  ): () => void
}

type QueuedPingWatch = {
  expiresAt: number
  onSettled: (fate: AgentMentionQueuedFate) => void
}

const WATCH_TTL_MS = 24 * 60 * 60 * 1000
const MAX_WATCHES = 500

function fateOf(state: QueuedMessageState | undefined): AgentMentionQueuedFate | null {
  switch (state) {
    case 'dispatched':
      return 'accepted'
    case 'withdrawn':
      return 'undelivered'
    case 'waiting':
    case 'returned':
    case undefined:
      return null
  }
}

/**
 * Live-only: a restart forgets every watch, and a card that never settles is dropped after a day
 * or once `max` newer watches crowd it out. A card that vanishes without a settled state settles
 * nothing, so the sender's item is left as it was rather than guessed at.
 */
export class AgentMentionQueuedPingWatches {
  private readonly bySession = new Map<string, Map<string, QueuedPingWatch>>()
  private count = 0
  private source: AgentMentionQueuedRowsSource | null = null
  private unsubscribe: (() => void) | null = null
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly max: number

  constructor(deps: { now?: () => number; ttlMs?: number; max?: number } = {}) {
    this.now = deps.now ?? Date.now
    this.ttlMs = deps.ttlMs ?? WATCH_TTL_MS
    this.max = deps.max ?? MAX_WATCHES
  }

  get size(): number {
    return this.count
  }

  watch(
    source: AgentMentionQueuedRowsSource,
    card: {
      sessionId: string
      messageId: string
      onSettled: (fate: AgentMentionQueuedFate) => void
    }
  ): void {
    if (this.source !== source) {
      this.clear()
      this.source = source
    }
    this.expire()
    if (this.count >= this.max) {
      this.dropOldest()
    }
    let watches = this.bySession.get(card.sessionId)
    if (!watches) {
      watches = new Map()
      this.bySession.set(card.sessionId, watches)
    }
    if (!watches.has(card.messageId)) {
      this.count++
    }
    watches.set(card.messageId, {
      expiresAt: this.now() + this.ttlMs,
      onSettled: card.onSettled
    })
    this.unsubscribe ??= source.observeQueuedMessages((sessionId, rows) =>
      this.observe(sessionId, rows)
    )
  }

  private observe(
    sessionId: string,
    rows: readonly { messageId: string; state: QueuedMessageState }[]
  ): void {
    if (!this.bySession.has(sessionId)) {
      return
    }
    this.expire()
    const watches = this.bySession.get(sessionId)
    if (!watches) {
      return
    }
    const settled: [QueuedPingWatch, AgentMentionQueuedFate][] = []
    for (const row of rows) {
      const watch = watches.get(row.messageId)
      const fate = watch ? fateOf(row.state) : null
      if (watch && fate) {
        this.remove(sessionId, row.messageId)
        settled.push([watch, fate])
      }
    }
    for (const [watch, fate] of settled) {
      watch.onSettled(fate)
    }
  }

  private remove(sessionId: string, messageId: string): void {
    const watches = this.bySession.get(sessionId)
    if (!watches?.delete(messageId)) {
      return
    }
    this.count--
    if (watches.size === 0) {
      this.bySession.delete(sessionId)
    }
    if (this.count === 0) {
      this.unsubscribe?.()
      this.unsubscribe = null
    }
  }

  private expire(): void {
    const now = this.now()
    for (const [sessionId, watches] of this.bySession) {
      for (const [messageId, watch] of watches) {
        if (watch.expiresAt <= now) {
          this.remove(sessionId, messageId)
        }
      }
    }
  }

  private dropOldest(): void {
    let oldest: { sessionId: string; messageId: string; expiresAt: number } | null = null
    for (const [sessionId, watches] of this.bySession) {
      for (const [messageId, watch] of watches) {
        if (!oldest || watch.expiresAt < oldest.expiresAt) {
          oldest = { sessionId, messageId, expiresAt: watch.expiresAt }
        }
      }
    }
    if (oldest) {
      this.remove(oldest.sessionId, oldest.messageId)
    }
  }

  private clear(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.bySession.clear()
    this.count = 0
  }
}
