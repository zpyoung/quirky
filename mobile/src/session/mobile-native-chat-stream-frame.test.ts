import { describe, expect, it } from 'vitest'
import { createNativeChatMerger, replaceList } from '../../../src/shared/native-chat-merge'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { applyMobileNativeChatStreamFrame } from './mobile-native-chat-stream-frame'

function message(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text: id }],
    timestamp: 0,
    source: 'transcript'
  }
}

const messages = (...ids: string[]) => ids.map(message)

type Frame = Parameters<typeof applyMobileNativeChatStreamFrame>[0]['frame']

/** Applies one frame over a window that retains `retained`. */
function apply(
  retained: string[],
  frame: Frame,
  { limit = 100, replaceSnapshot = false }: { limit?: number; replaceSnapshot?: boolean } = {}
) {
  const merger = createNativeChatMerger()
  if (retained.length > 0) {
    replaceList(merger, messages(...retained))
  }
  return applyMobileNativeChatStreamFrame({ merger, frame, limit, replaceSnapshot })
}

const FIRST = { limit: 40, replaceSnapshot: true }

describe('applyMobileNativeChatStreamFrame', () => {
  it('uses the first snapshot as the ordered base and carries pagination state', () => {
    const frame: Frame = {
      type: 'snapshot',
      messages: messages('a', 'b'),
      hasMore: true,
      beforeOffset: 123
    }
    expect(apply([], frame, FIRST)).toEqual({
      kind: 'messages',
      messages: messages('a', 'b'),
      hasMore: true,
      beforeOffset: 123,
      windowReplaced: true
    })
  })

  it('marks a pending snapshot so the caller can settle the view but not the read', () => {
    const frame: Frame = { type: 'snapshot', messages: [], hasMore: false, pending: true }
    expect(apply([], frame, FIRST)).toEqual({
      kind: 'messages',
      messages: [],
      hasMore: false,
      windowReplaced: true,
      pending: true
    })
  })

  it('leaves an ordinary snapshot unmarked', () => {
    const frame: Frame = { type: 'snapshot', messages: messages('a'), hasMore: false }
    expect(apply([], frame, FIRST)).not.toHaveProperty('pending')
  })

  it('merges reconnect snapshots and live appends into the bounded window', () => {
    const frame: Frame = {
      type: 'snapshot',
      messages: messages('b', 'c', 'd'),
      hasMore: true,
      beforeOffset: 20
    }
    expect(apply(['a', 'b'], frame, { limit: 3 })).toMatchObject({
      kind: 'messages',
      messages: messages('b', 'c', 'd'),
      cursorInvalidated: true,
      hasMore: true
    })
  })

  it.each([
    {
      name: 'refreshes paging metadata when a replay still starts at the retained oldest row',
      retained: ['a', 'b'],
      replay: ['a', 'b'],
      paging: { hasMore: false, beforeOffset: 0 },
      expected: { messages: messages('a', 'b'), hasMore: false, beforeOffset: 0 }
    },
    {
      name: 'keeps paged-in history when a reconnect replay overlaps it',
      retained: ['p1', 'p2', 'a', 'b'],
      replay: ['a', 'b', 'c'],
      paging: {},
      expected: { messages: messages('p1', 'p2', 'a', 'b', 'c') }
    },
    {
      // Adopting this `beforeOffset` would re-fetch 'p1'/'p2' and prepend them twice.
      name: 'ignores replay paging metadata that describes a row other than our oldest',
      retained: ['p1', 'p2', 'a', 'b'],
      replay: ['a', 'b'],
      paging: { hasMore: true, beforeOffset: 500 },
      expected: { messages: messages('p1', 'p2', 'a', 'b') }
    }
  ])('$name', ({ retained, replay, paging, expected }) => {
    const frame: Frame = { type: 'snapshot', messages: messages(...replay), ...paging }
    expect(apply(retained, frame)).toEqual({ kind: 'messages', ...expected })
  })

  it.each([
    {
      // A long outage cannot be stitched without a gap.
      name: 'replaces the window when a reconnect replay is disjoint from history',
      retained: ['old-1', 'old-2'],
      replay: ['fresh-1', 'fresh-2'],
      hasMore: true,
      beforeOffset: 900
    },
    {
      // `hasMore` so only the contiguity scan can reject the interleaved message.
      name: 'replaces a partially overlapping replay that no longer extends the retained tail',
      retained: ['old-1', 'shared', 'old-tail'],
      replay: ['shared', 'compacted-summary', 'old-tail'],
      hasMore: true,
      beforeOffset: 9
    },
    {
      name: 'replaces a replay that repeats retained ids out of order',
      retained: ['a', 'b', 'c'],
      replay: ['a', 'c', 'b'],
      hasMore: true,
      beforeOffset: 4
    },
    {
      // Merging would keep 'c', a row the replayed window no longer carries.
      name: 'replaces a replay that stops short of the retained newest row',
      retained: ['a', 'b', 'c'],
      replay: ['a', 'b'],
      hasMore: true,
      beforeOffset: 1
    },
    {
      name: 'replaces retained history when replay metadata says no earlier rows remain',
      retained: ['removed-1', 'removed-2', 'a', 'b'],
      replay: ['a', 'b'],
      hasMore: false,
      beforeOffset: 0
    },
    {
      // Boundary of the `firstIndex > 0` rule: one dropped row is still a dropped row.
      name: 'replaces retained history when a single row precedes an authoritative replay',
      retained: ['removed-1', 'a', 'b'],
      replay: ['a', 'b'],
      hasMore: false,
      beforeOffset: 0
    }
  ])('$name', ({ retained, replay, hasMore, beforeOffset }) => {
    const paging = { messages: messages(...replay), hasMore, beforeOffset }
    expect(apply(retained, { type: 'snapshot', ...paging })).toEqual({
      kind: 'messages',
      ...paging,
      windowReplaced: true
    })
  })

  it('keeps the pagination cursor when an append does not trim history', () => {
    expect(apply(['a'], { type: 'appended', messages: messages('b') }, { limit: 3 })).toEqual({
      kind: 'messages',
      messages: messages('a', 'b')
    })
  })

  it('replaces stale history for an explicit transcript replacement frame', () => {
    const frame: Frame = { type: 'replacement', messages: messages('new'), hasMore: false }
    expect(apply(['old'], frame, { limit: 40 })).toEqual({
      kind: 'messages',
      messages: messages('new'),
      hasMore: false,
      windowReplaced: true
    })
  })

  it('still treats the base snapshot as authoritative after a replacement frame', () => {
    // A replacement is not this subscription's base snapshot, so the first real one still replaces.
    const paging = { messages: messages('b', 'c'), hasMore: true, beforeOffset: 77 }
    expect(apply(['a', 'b'], { type: 'snapshot', ...paging }, { replaceSnapshot: true })).toEqual({
      kind: 'messages',
      ...paging,
      windowReplaced: true
    })
  })

  it('surfaces snapshot errors, reports a host end as an error, and ignores unrelated frames', () => {
    expect(apply([], { type: 'snapshot', error: 'Transcript unavailable' }, FIRST)).toEqual({
      kind: 'error',
      error: 'Transcript unavailable'
    })
    expect(apply([], { type: 'error', message: 'Socket closed' }, { limit: 40 })).toEqual({
      kind: 'error',
      error: 'Socket closed'
    })
    expect(apply([], { type: 'end' }, FIRST)).toEqual({
      kind: 'error',
      error: 'Transcript stream ended'
    })
    expect(apply([], { type: 'subscribed' }, FIRST)).toEqual({ kind: 'ignored' })
  })
})
