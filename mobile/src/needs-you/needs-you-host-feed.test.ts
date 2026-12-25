import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import type { RpcClient } from '../transport/rpc-client'
import { NEEDS_YOU_SETTLING_MS, needsYouHostFeedFor } from './needs-you-host-feed'

vi.mock('../transport/runtime-status-probe', () => ({
  startRuntimeStatusProbe: (_client: object, onStatus: (status: unknown) => void) => {
    onStatus({ capabilities: ['needs-you.v1'] })
    return () => {}
  }
}))
vi.mock('./needs-you-operations', () => ({
  readNeedsYouSnapshot: async () => ({ kind: 'failed' })
}))

const OPEN: InboxItem = {
  id: 'itm_1',
  kind: 'approval',
  source: { kind: 'plugin-approval', id: 'hold_1' },
  originalText: 'Ship it?',
  floor: null,
  blocked: true,
  informational: false,
  holdKey: 'hold_1',
  directNotice: null,
  hostId: 'local',
  remoteItemId: null,
  summary: null,
  deadlineAt: 0,
  state: 'direct',
  batchId: null,
  settledBy: null,
  createdAt: 1,
  updatedAt: 1
}
const PENDING = {
  ...OPEN,
  state: 'resolved',
  resolution: { by: 'you', surface: 'desktop', answerLabel: 'Approve', at: 2 },
  answerDelivery: 'pending'
}
const ACKNOWLEDGED = { ...PENDING, answerDelivery: 'acknowledged' }

function connectedFeed() {
  const stream: { onData: (data: unknown) => void } = { onData: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed only reads state and subscribes, both provided here.
  const client = {
    getState: () => 'connected',
    onStateChange: () => () => {},
    subscribe: (_method: string, _params: unknown, onData: (data: unknown) => void) => {
      stream.onData = onData
      return () => {}
    }
  } as unknown as RpcClient
  const feed = needsYouHostFeedFor(client)
  feed.subscribe(() => {})
  stream.onData({ type: 'ready', cursor: 'run:0' })
  const send = (item: object): void => stream.onData({ type: 'item', item, cursor: 'run:1' })
  return { feed, send }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('needs you host feed, answer delivery', () => {
  it('updates a settling item on pickup without extending how long it stays', () => {
    const { feed, send } = connectedFeed()
    send(OPEN)
    send(PENDING)
    vi.advanceTimersByTime(NEEDS_YOU_SETTLING_MS - 1_000)

    send(ACKNOWLEDGED)
    expect(feed.getState().settling.map((item) => item.answerDelivery)).toEqual(['acknowledged'])

    vi.advanceTimersByTime(1_000)
    expect(feed.getState().settling).toEqual([])
  })

  it('does not bring a row back for a late frame about an item that has left', () => {
    const { feed, send } = connectedFeed()
    send(OPEN)
    send(PENDING)
    vi.advanceTimersByTime(NEEDS_YOU_SETTLING_MS)

    send(ACKNOWLEDGED)

    expect(feed.getState().items).toEqual([])
    expect(feed.getState().settling).toEqual([])
  })
})
