import { describe, expect, it, vi } from 'vitest'
import type { QueuedMessageState } from '../../native-chat/agent-session-journal/queued-message-table'
import {
  AgentMentionQueuedPingWatches,
  type AgentMentionQueuedRowsSource
} from './agent-mention-queued-ping-watch'

type Rows = readonly { messageId: string; state: QueuedMessageState }[]

/** Stands in for the host's queued-card publish: the test calls `publish` as a commit would. */
function rowsSource() {
  let observer: ((sessionId: string, rows: Rows) => void) | null = null
  const source: AgentMentionQueuedRowsSource = {
    observeQueuedMessages: (next) => {
      observer = next
      return () => {
        observer = null
      }
    }
  }
  return {
    source,
    publish: (sessionId: string, rows: Rows) => observer?.(sessionId, rows),
    observing: () => observer !== null
  }
}

describe('AgentMentionQueuedPingWatches', () => {
  it('reports a queued ping delivered once its card is dispatched, and only once', () => {
    const host = rowsSource()
    const watches = new AgentMentionQueuedPingWatches()
    const onSettled = vi.fn()
    watches.watch(host.source, { sessionId: 'neon', messageId: 'card-1', onSettled })

    host.publish('neon', [{ messageId: 'card-1', state: 'waiting' }])
    expect(onSettled).not.toHaveBeenCalled()
    host.publish('neon', [{ messageId: 'card-1', state: 'dispatched' }])
    host.publish('neon', [{ messageId: 'card-1', state: 'dispatched' }])

    expect(onSettled.mock.calls).toEqual([['accepted']])
    expect(host.observing()).toBe(false)
  })

  it('reports a ping deleted from the queue as undelivered', () => {
    const host = rowsSource()
    const watches = new AgentMentionQueuedPingWatches()
    const onSettled = vi.fn()
    watches.watch(host.source, { sessionId: 'neon', messageId: 'card-1', onSettled })

    host.publish('neon', [{ messageId: 'card-1', state: 'withdrawn' }])

    expect(onSettled.mock.calls).toEqual([['undelivered']])
  })

  it('settles nothing when the card vanishes with no settled state, or another chat publishes', () => {
    const host = rowsSource()
    const watches = new AgentMentionQueuedPingWatches()
    const onSettled = vi.fn()
    watches.watch(host.source, { sessionId: 'neon', messageId: 'card-1', onSettled })

    host.publish('alpha', [{ messageId: 'card-1', state: 'dispatched' }])
    host.publish('neon', [])

    expect(onSettled).not.toHaveBeenCalled()
    expect(watches.size).toBe(1)
  })

  it('drops a watch that never settles once it expires, and the oldest past the cap', () => {
    let now = 0
    const host = rowsSource()
    const watches = new AgentMentionQueuedPingWatches({ now: () => now, ttlMs: 1000, max: 2 })
    const expired = vi.fn()
    watches.watch(host.source, { sessionId: 'neon', messageId: 'old', onSettled: expired })
    now = 1000
    host.publish('neon', [{ messageId: 'old', state: 'dispatched' }])
    expect(expired).not.toHaveBeenCalled()
    expect(host.observing()).toBe(false)

    const crowded = vi.fn()
    watches.watch(host.source, { sessionId: 'neon', messageId: 'a', onSettled: crowded })
    now += 1
    watches.watch(host.source, { sessionId: 'neon', messageId: 'b', onSettled: vi.fn() })
    now += 1
    watches.watch(host.source, { sessionId: 'neon', messageId: 'c', onSettled: vi.fn() })
    host.publish('neon', [{ messageId: 'a', state: 'withdrawn' }])

    expect(crowded).not.toHaveBeenCalled()
    expect(watches.size).toBe(2)
  })
})
