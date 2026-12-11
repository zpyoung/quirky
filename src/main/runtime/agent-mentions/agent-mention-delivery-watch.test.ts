import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalSubmission } from '../../../shared/agent-session-journal-types'
import {
  AgentMentionDeliveryWatches,
  type AgentMentionDeliveryObserver,
  type AgentMentionDeliveryObserverSource,
  type AgentMentionDeliveryQueueRow
} from './agent-mention-delivery-watch'

function deliverySource() {
  let observer: AgentMentionDeliveryObserver | null = null
  const source: AgentMentionDeliveryObserverSource = (next) => {
    observer = next
    return () => {
      observer = null
    }
  }
  const publish = (
    sessionId: string,
    rows: readonly AgentMentionDeliveryQueueRow[],
    dispatchState?: AgentJournalSubmission['dispatchState'],
    epoch = 'epoch-1',
    queuedMessageId = rows.find((row) => row.consumedAs)?.messageId
  ) =>
    observer?.(sessionId, {
      epoch,
      queuedMessages: { list: () => rows },
      submission: (id) =>
        dispatchState
          ? { dispatchState, ...(id === 'sent-1' && queuedMessageId ? { queuedMessageId } : {}) }
          : undefined
    })
  return { source, publish, observing: () => observer !== null }
}

const CARD = { kind: 'card', id: 'card-1', targetEpoch: 'epoch-1' } as const
const DISPATCHED = [{ messageId: CARD.id, state: 'dispatched', consumedAs: 'sent-1' }] as const

function queued(state: 'waiting' | 'returned' | 'withdrawn'): AgentMentionDeliveryQueueRow[] {
  return [{ messageId: CARD.id, state, consumedAs: null }]
}

describe('agent mention delivery watches', () => {
  it('does not mark a pending handoff delivered, and revisits a card returned to the queue', () => {
    const host = deliverySource()
    const watches = new AgentMentionDeliveryWatches()
    const report = vi.fn()
    watches.watch(host.source, 'neon', CARD, 'queued', report)

    host.publish('neon', queued('waiting'))
    host.publish('neon', DISPATCHED, 'pending')
    host.publish('neon', queued('returned'), 'rejected')
    host.publish('neon', DISPATCHED, 'pending')
    host.publish('neon', DISPATCHED, 'accepted')
    host.publish('neon', DISPATCHED, 'accepted')

    expect(report.mock.calls).toEqual([['pending'], ['queued'], ['pending'], ['accepted']])
    expect(host.observing()).toBe(false)
  })

  it('can settle a recovered queue card alongside a direct submission', () => {
    const host = deliverySource()
    const watches = new AgentMentionDeliveryWatches()
    const recovered = vi.fn()
    const direct = vi.fn()
    watches.watch(host.source, 'neon', CARD, undefined, recovered)
    watches.watch(
      host.source,
      'neon',
      { kind: 'submission', id: 'direct', targetEpoch: 'epoch-1' },
      'pending',
      direct
    )

    host.publish('neon', queued('withdrawn'), 'accepted')

    expect(recovered.mock.calls).toEqual([['undelivered']])
    expect(direct.mock.calls).toEqual([['accepted']])
    expect(host.observing()).toBe(false)
  })

  it('does not settle an absent card or a card belonging to another chat', () => {
    const host = deliverySource()
    const watches = new AgentMentionDeliveryWatches()
    const report = vi.fn()
    watches.watch(host.source, 'neon', CARD, 'queued', report)

    host.publish('other', DISPATCHED, 'accepted')
    host.publish('neon', [])

    expect(report).not.toHaveBeenCalled()
    expect(watches.size).toBe(1)
  })

  it('does not accept a different card handoff or a later journal epoch', () => {
    const host = deliverySource()
    const watches = new AgentMentionDeliveryWatches()
    const report = vi.fn()
    watches.watch(host.source, 'neon', CARD, 'pending', report)

    host.publish('neon', DISPATCHED, 'accepted', 'epoch-1', 'another-card')
    host.publish('neon', DISPATCHED, 'accepted', 'epoch-2')

    expect(report).not.toHaveBeenCalled()
    expect(host.observing()).toBe(false)
  })

  it('bounds watches whose cards never settle', () => {
    let now = 0
    const host = deliverySource()
    const watches = new AgentMentionDeliveryWatches({ now: () => now, ttlMs: 1000, max: 1 })
    const expired = vi.fn()
    watches.watch(host.source, 'neon', CARD, 'queued', expired)
    now = 1000
    host.publish('neon', DISPATCHED, 'accepted')
    expect(expired).not.toHaveBeenCalled()
    expect(host.observing()).toBe(false)

    const crowded = vi.fn()
    const newcomer = vi.fn()
    watches.watch(host.source, 'neon', CARD, 'queued', crowded)
    watches.watch(host.source, 'other', CARD, 'queued', newcomer)
    host.publish('neon', queued('withdrawn'))
    host.publish('other', queued('withdrawn'))
    expect(crowded).not.toHaveBeenCalled()
    expect(newcomer.mock.calls).toEqual([['undelivered']])
  })
})
