import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { NEEDS_YOU_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { needsYouItemView, type NeedsYouItem } from '../../../../shared/needs-you/needs-you-types'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/runtime-rpc-subscribe'

const mocks = vi.hoisted(() => {
  const streams: { params: unknown; handlers: RuntimeRpcSubscriptionHandlers }[] = []
  return { streams }
})

vi.mock('@/runtime/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: vi.fn(
    async (
      _target: unknown,
      _method: string,
      params: unknown,
      handlers: RuntimeRpcSubscriptionHandlers
    ) => {
      mocks.streams.push({ params, handlers })
      return { unsubscribe: vi.fn() }
    }
  )
}))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => [NEEDS_YOU_CAPABILITY],
  ensureLocalRuntimeCapabilities: () => Promise.resolve([NEEDS_YOU_CAPABILITY]),
  subscribeLocalRuntimeCapabilitiesKnown: () => () => undefined
}))

import { retainNeedsYouSync } from './needs-you-sync'

const initialState = useAppStore.getState()

function ledgerItem(id: string): NeedsYouItem {
  return needsYouItemView({
    id,
    kind: 'ask',
    source: { kind: 'ask', id },
    originalText: id,
    floor: null,
    blocked: true,
    informational: false,
    holdKey: `ask:${id}`,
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
  })
}

function publishedIds(): string[] {
  const host = useAppStore.getState().needsYouHosts.local
  return host?.mode === 'ledger' ? host.items.map((item) => item.id) : []
}

function endedRevision(): number {
  const host = useAppStore.getState().needsYouHosts.local
  return host?.mode === 'ledger' ? host.endedRevision : -1
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

describe('needs-you ledger sync', () => {
  let release: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.streams.length = 0
    release = retainNeedsYouSync()
  })

  afterEach(() => {
    release()
    useAppStore.setState(initialState, true)
    vi.useRealTimers()
  })

  it('replays from scratch when the first replay is cut off before ready', async () => {
    await flush()
    const first = mocks.streams[0]
    first.handlers.onEvent({ type: 'item', item: ledgerItem('a'), cursor: 'run:1' })
    first.handlers.onClose()

    await vi.advanceTimersByTimeAsync(1_000)
    const second = mocks.streams[1]
    expect(second.params).toEqual({})

    second.handlers.onEvent({ type: 'item', item: ledgerItem('a'), cursor: 'run:1' })
    second.handlers.onEvent({ type: 'item', item: ledgerItem('b'), cursor: 'run:2' })
    second.handlers.onEvent({ type: 'ready', cursor: 'run:2' })

    expect(publishedIds()).toEqual(['a', 'b'])
  })

  it('resumes from the ready cursor once a replay completed', async () => {
    await flush()
    const first = mocks.streams[0]
    first.handlers.onEvent({ type: 'item', item: ledgerItem('a'), cursor: 'run:1' })
    first.handlers.onEvent({ type: 'ready', cursor: 'run:1' })
    first.handlers.onClose()

    await vi.advanceTimersByTimeAsync(1_000)

    expect(mocks.streams[1].params).toEqual({ after: 'run:1' })
  })

  it('raises the ended revision for an ended item, a resumed replay and a gap', async () => {
    await flush()
    const first = mocks.streams[0]
    first.handlers.onEvent({ type: 'ready', cursor: 'run:1' })
    const afterReady = endedRevision()

    // already dropped here, so only the revision can tell Recent the pickup arrived
    const ended: NeedsYouItem = { ...ledgerItem('a'), state: 'resolved' }
    first.handlers.onEvent({ type: 'item', item: ended, cursor: 'run:2' })
    const afterEnded = endedRevision()
    expect(afterEnded).toBeGreaterThan(afterReady)

    first.handlers.onClose()
    await vi.advanceTimersByTimeAsync(1_000)
    mocks.streams[1].handlers.onEvent({ type: 'ready', cursor: 'run:3' })
    const afterResume = endedRevision()
    expect(afterResume).toBeGreaterThan(afterEnded)

    mocks.streams[1].handlers.onEvent({ type: 'gap' })
    await flush()
    mocks.streams[2].handlers.onEvent({ type: 'ready', cursor: 'run:4' })
    expect(endedRevision()).toBeGreaterThan(afterResume)
  })
})
