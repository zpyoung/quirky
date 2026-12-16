import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  clearStructuredAgentSessionPendingSends,
  holdStructuredAgentSessionSends,
  publishStructuredAgentSessionSends
} from '../native-chat/structured-agent-session-pending-sends'
import { chatSlotsSettled, subscribeChatSlotsSettled } from './chat-activation-gate'
import { registerChatSlot } from './chat-mounted-slots'

type FakeFeed = {
  statuses: Map<string, AgentSessionStatusSummary['status']>
  unverifiable: Set<string>
  snapshotDelivered: boolean
  listeners: Set<() => void>
  activations: number
}

const feeds = vi.hoisted(() => new Map<string, unknown>())

vi.mock('@/runtime/structured-agent-session-status-feed', () => ({
  structuredAgentSessionStatusFeedKey: (target: RuntimeClientTarget) =>
    target.kind === 'local' ? 'local' : `environment:${target.environmentId}`,
  getStructuredAgentSessionStatusFeed: (target: RuntimeClientTarget) => {
    const key = target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
    return feeds.get(key)
  }
}))

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const REMOTE: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }

function installFeed(key: string): FakeFeed {
  const fake: FakeFeed = {
    statuses: new Map(),
    unverifiable: new Set(),
    snapshotDelivered: true,
    listeners: new Set(),
    activations: 0
  }
  feeds.set(key, {
    activate: () => {
      fake.activations += 1
      return () => {
        fake.activations -= 1
      }
    },
    subscribe: (listener: () => void) => {
      fake.listeners.add(listener)
      return () => fake.listeners.delete(listener)
    },
    getSnapshot: () =>
      new Map([...fake.statuses].map(([sessionId, status]) => [sessionId, { sessionId, status }])),
    getSessionObservation: (sessionId: string) =>
      fake.unverifiable.has(sessionId) ? 'unverifiable' : 'live',
    hasStatusSnapshot: () => fake.snapshotDelivered
  })
  return fake
}

function mount(sessionId: string, target: RuntimeClientTarget = LOCAL): () => void {
  return registerChatSlot({
    slotId: `slot-${sessionId}`,
    surface: 'tab',
    sessionId,
    target,
    hasFocus: () => false
  })
}

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  feeds.clear()
  clearStructuredAgentSessionPendingSends('s1')
})

describe('chatSlotsSettled', () => {
  it('is settled with no mounted slots', () => {
    expect(chatSlotsSettled()).toEqual({ settled: true })
  })

  it('is settled when every mounted session is idle with no send out', () => {
    const feed = installFeed('local')
    feed.statuses.set('s1', 'idle')
    cleanups.push(mount('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: true })
  })

  it('is settled for a known chat that has never run a turn', () => {
    const feed = installFeed('local')
    feed.statuses.set('s1', null)
    cleanups.push(mount('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: true })
  })

  it('is not settled for a never-run chat whose host observation is unverifiable', () => {
    const feed = installFeed('local')
    feed.statuses.set('s1', null)
    feed.unverifiable.add('s1')
    cleanups.push(mount('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })

  it('is not settled for a never-run chat while a local send has not been answered', () => {
    const feed = installFeed('local')
    feed.statuses.set('s1', null)
    cleanups.push(mount('s1'))
    cleanups.push(holdStructuredAgentSessionSends('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })

  it.each(['working', 'attention'] as const)('is not settled while status is %s', (status) => {
    const feed = installFeed('local')
    feed.statuses.set('s1', status)
    cleanups.push(mount('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })

  it('is settled for a chat the connected host has not heard of yet', () => {
    installFeed('local')
    cleanups.push(mount('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: true })
  })

  it('is not settled for an absent chat while the feed has no status snapshot', () => {
    const feed = installFeed('local')
    feed.snapshotDelivered = false
    cleanups.push(mount('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })

  it('is not settled for an absent chat while a local send has not been answered', () => {
    installFeed('local')
    cleanups.push(mount('s1'))
    cleanups.push(holdStructuredAgentSessionSends('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })

  it('is not settled when the host observation is unverifiable', () => {
    const feed = installFeed('local')
    feed.statuses.set('s1', 'idle')
    feed.unverifiable.add('s1')
    cleanups.push(mount('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })

  it('is not settled while a local send has not been answered', () => {
    const feed = installFeed('local')
    feed.statuses.set('s1', 'idle')
    cleanups.push(mount('s1'))
    cleanups.push(holdStructuredAgentSessionSends('s1'))

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })

  it('lists each waiting session once across slots and hosts', () => {
    installFeed('local').statuses.set('s1', 'working')
    installFeed('environment:env-1').statuses.set('s2', 'idle')
    cleanups.push(mount('s1'), mount('s2', REMOTE))
    cleanups.push(
      registerChatSlot({
        slotId: 'avatar-s1',
        surface: 'avatar',
        sessionId: 's1',
        target: LOCAL,
        hasFocus: () => false
      })
    )

    expect(chatSlotsSettled()).toEqual({ settled: false, waitingOn: ['s1'] })
  })
})

describe('subscribeChatSlotsSettled', () => {
  it('notifies on feed changes and send changes of mounted slots, then stops after unsubscribe', () => {
    const feed = installFeed('local')
    feed.statuses.set('s1', 'working')
    cleanups.push(mount('s1'))
    const listener = vi.fn()
    const unsubscribe = subscribeChatSlotsSettled(listener)

    for (const notify of feed.listeners) {
      notify()
    }
    publishStructuredAgentSessionSends('s1', { notice: null })
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    expect(feed.listeners.size).toBe(0)
    publishStructuredAgentSessionSends('s1', { notice: null })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('notifies when a slot mounts and keeps its host feed active until unsubscribed', () => {
    const feed = installFeed('local')
    const listener = vi.fn()
    const unsubscribe = subscribeChatSlotsSettled(listener)
    expect(feed.activations).toBe(0)

    cleanups.push(mount('s1'))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(feed.activations).toBe(1)

    unsubscribe()
    expect(feed.activations).toBe(0)
  })
})
