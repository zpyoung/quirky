import type { AgentJournalSubmission } from '../../../shared/agent-session-journal-types'
import type { AgentMentionItemDelivery } from '../../../shared/agent-session-mention-item'
import type { QueuedMessageRow } from '../../native-chat/agent-session-journal/queued-message-table'

export type AgentMentionDeliveryQueueRow = Pick<
  QueuedMessageRow,
  'messageId' | 'state' | 'consumedAs'
>

export type AgentMentionDeliveryJournal = {
  queuedMessages: { list(): readonly AgentMentionDeliveryQueueRow[] }
  epoch: string
  submission(
    id: string
  ): Pick<AgentJournalSubmission, 'dispatchState' | 'queuedMessageId'> | undefined
}

export type AgentMentionDeliveryObserver = (
  sessionId: string,
  journal: AgentMentionDeliveryJournal
) => void

export type AgentMentionDeliveryObserverSource = (
  observer: AgentMentionDeliveryObserver
) => () => void

export type AgentMentionDeliveryReference = {
  kind: 'card' | 'submission'
  id: string
  targetEpoch: string
}

type Watch = {
  expiresAt: number
  reference: AgentMentionDeliveryReference
  status?: AgentMentionItemDelivery
  report: (status: AgentMentionItemDelivery) => void
}

const WATCH_TTL_MS = 24 * 60 * 60 * 1000
const MAX_WATCHES = 500

export class AgentMentionDeliveryWatches {
  private readonly bySession = new Map<string, Map<string, Watch>>()
  private count = 0
  private source: AgentMentionDeliveryObserverSource | null = null
  private unsubscribe: (() => void) | null = null

  constructor(private readonly deps: { now?: () => number; ttlMs?: number; max?: number } = {}) {}

  get size(): number {
    return this.count
  }

  watch(
    source: AgentMentionDeliveryObserverSource,
    sessionId: string,
    reference: AgentMentionDeliveryReference,
    status: AgentMentionItemDelivery | undefined,
    report: Watch['report']
  ): void {
    if (this.source !== source) {
      this.clear()
      this.source = source
    }
    const now = this.deps.now?.() ?? Date.now()
    this.expire(now)
    const key = `${reference.targetEpoch}:${reference.kind}:${reference.id}`
    if (this.bySession.get(sessionId)?.has(key)) {
      return
    }
    if (this.count >= (this.deps.max ?? MAX_WATCHES)) {
      this.dropOldest()
    }
    let watches = this.bySession.get(sessionId)
    if (!watches) {
      watches = new Map()
      this.bySession.set(sessionId, watches)
    }
    this.count++
    watches.set(key, {
      reference,
      status,
      expiresAt: now + (this.deps.ttlMs ?? WATCH_TTL_MS),
      report
    })
    this.unsubscribe ??= source((id, journal) => this.refresh(id, journal))
  }

  refresh(sessionId: string, journal: AgentMentionDeliveryJournal): void {
    if (!this.bySession.has(sessionId)) {
      return
    }
    this.expire(this.deps.now?.() ?? Date.now())
    const watches = this.bySession.get(sessionId)
    if (!watches) {
      return
    }
    let cardsById: Map<string, AgentMentionDeliveryQueueRow> | undefined
    for (const [key, watch] of watches) {
      const { id, kind, targetEpoch } = watch.reference
      if (journal.epoch !== targetEpoch) {
        this.remove(sessionId, key)
        continue
      }
      let state: AgentMentionItemDelivery | undefined
      if (kind === 'card') {
        cardsById ??= new Map(journal.queuedMessages.list().map((row) => [row.messageId, row]))
        const card = cardsById.get(id)
        if (card?.state === 'withdrawn') {
          state = 'undelivered'
        } else if (card?.state === 'waiting' || card?.state === 'returned') {
          state = 'queued'
        } else if (card?.state === 'dispatched' && card.consumedAs) {
          const handoff = journal.submission(card.consumedAs)
          if (handoff?.queuedMessageId === id) {
            // A rejected handoff can return; only the card's withdrawal proves it's gone.
            state = handoff.dispatchState === 'rejected' ? 'pending' : handoff.dispatchState
          }
        }
      } else {
        const direct = journal.submission(id)
        if (direct && !direct.queuedMessageId) {
          state = direct.dispatchState === 'rejected' ? 'undelivered' : direct.dispatchState
        }
      }
      if (state !== undefined && state !== watch.status) {
        watch.status = state
        if (state === 'accepted' || state === 'undelivered') {
          this.remove(sessionId, key)
        }
        watch.report(state)
      }
    }
  }

  private remove(sessionId: string, key: string): void {
    const watches = this.bySession.get(sessionId)
    if (!watches?.delete(key)) {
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

  private expire(now: number): void {
    for (const [sessionId, watches] of this.bySession) {
      for (const [key, watch] of watches) {
        if (watch.expiresAt <= now) {
          this.remove(sessionId, key)
        }
      }
    }
  }

  private dropOldest(): void {
    let oldest: { sessionId: string; key: string; expiresAt: number } | undefined
    for (const [sessionId, watches] of this.bySession) {
      for (const [key, watch] of watches) {
        if (!oldest || watch.expiresAt < oldest.expiresAt) {
          oldest = { sessionId, key, expiresAt: watch.expiresAt }
        }
      }
    }
    if (oldest) {
      this.remove(oldest.sessionId, oldest.key)
    }
  }

  clear(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.bySession.clear()
    this.count = 0
  }
}
