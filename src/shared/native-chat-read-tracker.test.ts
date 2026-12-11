import { describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from './native-chat-types'
import {
  advancesAgentSessionReadPosition,
  type AgentSessionReadPosition,
  type AgentSessionReadPositionReply
} from './agent-session-read-position'
import {
  NativeChatReadTracker,
  nativeChatReadRepliesFromMessages,
  nativeChatRepliesSeen,
  nativeChatUnreadItemId,
  resolveNativeChatUnreadAnchor,
  type NativeChatReadReply,
  type NativeChatReadWindow
} from './native-chat-read-tracker'

const EPOCH = 'epoch-1'

const reply = (itemId: string, sequence: number, settled = true): NativeChatReadReply => ({
  itemId,
  position: { sequence, index: 0 },
  settled
})

const at = (
  { itemId, position }: NativeChatReadReply,
  epoch = EPOCH
): AgentSessionReadPosition => ({
  epoch,
  itemId,
  position
})

// r0 was read before the owner left; r1 to r4 arrived while away
const R = [reply('r0', 1), reply('r1', 3), reply('r2', 5), reply('r3', 7), reply('r4', 9)]
const whole: NativeChatReadWindow = { replies: R, complete: true }

/** The owning host as the read-position methods behave: keeps one place per epoch, never moves
 *  it back, and names the first reply after it on read. */
function fakeHost(replies: readonly NativeChatReadReply[], saved: AgentSessionReadPosition | null) {
  let position = saved
  const writes: AgentSessionReadPosition[] = []
  return {
    writes,
    get position() {
      return position
    },
    set position(next) {
      position = next
    },
    read(): AgentSessionReadPositionReply {
      if (!position) {
        return { position: null }
      }
      const kept = position
      const next = replies.find((each) => each.position.sequence > kept.position.sequence)
      return { position, firstUnreadReplyItemId: next?.itemId ?? null }
    },
    async markRead(candidate: AgentSessionReadPosition) {
      writes.push(candidate)
      if (advancesAgentSessionReadPosition(position, candidate)) {
        position = candidate
      }
      return { position }
    }
  }
}

type Timers = { run: () => Promise<void>; pending: () => number }

function visit(
  opened: AgentSessionReadPositionReply | null,
  write: (
    position: AgentSessionReadPosition
  ) => Promise<{ position: AgentSessionReadPosition | null } | null>,
  epoch = EPOCH
) {
  const queued: (() => void)[] = []
  const tracker = new NativeChatReadTracker({
    epoch,
    opened,
    write,
    onAnchor: () => {},
    setTimer: (run) => queued.push(run),
    clearTimer: () => queued.splice(0)
  })
  const timers: Timers = {
    run: async () => {
      while (queued.length > 0) {
        queued.shift()!()
        // a real task boundary, so the write's answer lands before the next timer is read
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    },
    pending: () => queued.length
  }
  return { tracker, timers }
}

describe('resolveNativeChatUnreadAnchor', () => {
  it('draws nothing for a host without read positions', () => {
    expect(resolveNativeChatUnreadAnchor(null, EPOCH, whole)).toEqual({ kind: 'none' })
  })

  it('draws nothing for a saved place in a replaced epoch', () => {
    const opened = { position: at(R[1]!, 'old-epoch'), firstUnreadReplyItemId: 'r2' }
    expect(resolveNativeChatUnreadAnchor(opened, EPOCH, whole)).toEqual({ kind: 'none' })
  })

  it('waits for the named first unread reply when it predates the loaded page', () => {
    const opened = { position: at(R[1]!), firstUnreadReplyItemId: 'r2' }
    const page = { replies: R.slice(3), complete: false }
    expect(resolveNativeChatUnreadAnchor(opened, EPOCH, page)).toEqual({
      kind: 'pending',
      itemId: 'r2'
    })
    expect(
      resolveNativeChatUnreadAnchor(opened, EPOCH, { replies: R.slice(2), complete: false })
    ).toEqual({ kind: 'placed', itemId: 'r2' })
  })

  it('never takes a page edge for the first unread reply without the host naming it', () => {
    const opened = { position: at(R[1]!) }
    expect(
      resolveNativeChatUnreadAnchor(opened, EPOCH, { replies: R.slice(3), complete: false })
    ).toEqual({ kind: 'pending' })
    // the saved reply loaded proves nothing sits between it and the next one
    expect(
      resolveNativeChatUnreadAnchor(opened, EPOCH, { replies: R.slice(1), complete: false })
    ).toEqual({ kind: 'placed', itemId: 'r2' })
  })

  it('waits on an empty window that has more to load instead of drawing nothing', () => {
    const opened = { position: at(R[1]!) }
    expect(resolveNativeChatUnreadAnchor(opened, EPOCH, { replies: [], complete: false })).toEqual({
      kind: 'pending'
    })
    expect(resolveNativeChatUnreadAnchor(opened, EPOCH, { replies: [], complete: true })).toEqual({
      kind: 'none'
    })
  })
})

describe('NativeChatReadTracker', () => {
  it('after reading two of four on one device, the next opens with the line above the third', async () => {
    const host = fakeHost(R, at(R[0]!))
    const phone = visit(host.read(), host.markRead)
    phone.tracker.setWindow(whole)
    expect(nativeChatUnreadItemId(phone.tracker.anchor)).toBe('r1')
    phone.tracker.see(['r1'])
    phone.tracker.see(['r2'])
    phone.tracker.close()
    await phone.timers.run()
    await vi.waitFor(() => expect(host.position?.itemId).toBe('r2'))
    expect(host.writes).toHaveLength(1)

    const desktop = visit(host.read(), host.markRead)
    desktop.tracker.setWindow(whole)
    expect(nativeChatUnreadItemId(desktop.tracker.anchor)).toBe('r3')
    desktop.tracker.see(['r3', 'r4'])
    // the line stays above r3 for the visit, however far the reader gets
    expect(nativeChatUnreadItemId(desktop.tracker.anchor)).toBe('r3')
    await desktop.timers.run()
    await vi.waitFor(() => expect(host.position?.itemId).toBe('r4'))

    const again = visit(host.read(), host.markRead)
    again.tracker.setWindow(whole)
    expect(again.tracker.anchor).toEqual({ kind: 'none' })
  })

  it('does not advance past a reply the reader jumped over', async () => {
    const host = fakeHost(R, at(R[0]!))
    const { tracker, timers } = visit(host.read(), host.markRead)
    tracker.setWindow(whole)
    tracker.see(['r1', 'r3', 'r4'])
    await timers.run()
    await vi.waitFor(() => expect(host.position?.itemId).toBe('r1'))
    tracker.see(['r2'])
    await timers.run()
    await vi.waitFor(() => expect(host.position?.itemId).toBe('r4'))
  })

  it('never counts a reply seen while it was still streaming', async () => {
    const host = fakeHost(R, at(R[0]!))
    const { tracker, timers } = visit(host.read(), host.markRead)
    tracker.setWindow({ replies: [R[0]!, reply('r1', 3, false)], complete: true })
    tracker.see(['r1'])
    await timers.run()
    expect(host.writes).toEqual([])
    tracker.setWindow({ replies: [R[0]!, R[1]!], complete: true })
    expect(timers.pending()).toBe(0)
  })

  it('keeps a later place another device wrote, and stops after a stale write', async () => {
    const host = fakeHost(R, at(R[0]!))
    const { tracker, timers } = visit(host.read(), host.markRead)
    tracker.setWindow(whole)
    host.position = at(R[4]!)
    tracker.see(['r1', 'r2'])
    await timers.run()
    expect(host.writes.map((each) => each.itemId)).toEqual(['r2'])
    expect(host.position?.itemId).toBe('r4')
    tracker.see(['r3'])
    await timers.run()
    // r3 is behind what the host now keeps, so nothing more is sent
    expect(host.writes).toHaveLength(1)
  })

  it('sets a baseline from what the reader sees when the host has no saved place', async () => {
    const host = fakeHost(R, null)
    const { tracker, timers } = visit(host.read(), host.markRead)
    tracker.setWindow(whole)
    expect(tracker.anchor).toEqual({ kind: 'none' })
    tracker.see(['r3', 'r4'])
    await timers.run()
    await vi.waitFor(() => expect(host.position?.itemId).toBe('r4'))
  })

  it('writes in the live epoch only, and stops when the host has replaced it', async () => {
    const stale = { position: at(R[2]!, 'old-epoch'), firstUnreadReplyItemId: 'r3' }
    const write = vi.fn(async (position: AgentSessionReadPosition) => ({
      position: { ...position, epoch: 'epoch-2' }
    }))
    const { tracker, timers } = visit(stale, write)
    tracker.setWindow(whole)
    expect(tracker.anchor).toEqual({ kind: 'none' })
    tracker.see(['r3'])
    await timers.run()
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ epoch: EPOCH, itemId: 'r3' }))
    tracker.see(['r4'])
    await timers.run()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('crosses a gap before the loaded page only with the host naming the next reply', async () => {
    const host = fakeHost(R, at(R[1]!))
    const page = { replies: R.slice(3), complete: false }
    const named = visit(host.read(), host.markRead)
    named.tracker.setWindow(page)
    named.tracker.see(['r3', 'r4'])
    await named.timers.run()
    // r2 is not loaded, so seeing r3 and r4 proves nothing about it
    expect(host.writes).toEqual([])
    expect(named.tracker.anchor).toEqual({ kind: 'pending', itemId: 'r2' })
    named.tracker.setWindow({ replies: R.slice(2), complete: false })
    expect(nativeChatUnreadItemId(named.tracker.anchor)).toBe('r2')
    named.tracker.see(['r2'])
    await named.timers.run()
    await vi.waitFor(() => expect(host.position?.itemId).toBe('r4'))
  })

  it('never writes to a host without read positions', async () => {
    const write = vi.fn()
    const { tracker, timers } = visit(null, write)
    tracker.setWindow(whole)
    tracker.see(['r1', 'r2', 'r3', 'r4'])
    tracker.close()
    await timers.run()
    expect(tracker.anchor).toEqual({ kind: 'none' })
    expect(write).not.toHaveBeenCalled()
  })

  it('retries a failed write for the same epoch, and not after the epoch is discarded', async () => {
    const write = vi
      .fn<(position: AgentSessionReadPosition) => Promise<{ position: AgentSessionReadPosition }>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (position) => ({ position }))
    const { tracker, timers } = visit({ position: at(R[0]!), firstUnreadReplyItemId: 'r1' }, write)
    tracker.setWindow(whole)
    tracker.see(['r1'])
    await timers.run()
    expect(write).toHaveBeenCalledTimes(2)

    const lost = vi.fn().mockRejectedValue(new Error('offline'))
    const other = visit({ position: at(R[0]!), firstUnreadReplyItemId: 'r1' }, lost)
    other.tracker.setWindow(whole)
    other.tracker.see(['r1'])
    other.tracker.flush()
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1))
    other.tracker.discard()
    await other.timers.run()
    expect(lost).toHaveBeenCalledTimes(1)
  })
})

describe('nativeChatRepliesSeen', () => {
  const view = { top: 100, bottom: 600 }

  it('counts a reply once its end is in view, however tall the bubble', () => {
    const ends = [
      { itemId: 'above', bottom: 90 },
      { itemId: 'ends-in-view', bottom: 400 },
      { itemId: 'tall-cut-off', bottom: 900 }
    ]
    expect(nativeChatRepliesSeen(true, view, ends)).toEqual(['ends-in-view'])
  })

  it('sees nothing in a hidden tab or a backgrounded phone', () => {
    expect(nativeChatRepliesSeen(false, view, [{ itemId: 'r1', bottom: 400 }])).toEqual([])
  })
})

describe('nativeChatReadRepliesFromMessages', () => {
  const row = (
    id: string,
    sequence: number | null,
    extra: Partial<NativeChatMessage> = {}
  ): NativeChatMessage => ({
    id,
    role: 'assistant',
    timestamp: null,
    source: 'transcript',
    blocks: [{ type: 'text', text: `${id} says` }],
    ...(sequence === null ? {} : { journalPosition: { sequence, index: 0 } }),
    ...extra
  })

  it('counts the root replies the journal places, in journal order, as the host does', () => {
    const replies = nativeChatReadRepliesFromMessages([
      row('later', 9),
      row('streaming', 11, { state: 'running' }),
      row('subagent', 5, { agentId: 'sub-1' }),
      row('unplaced', null),
      row('owner', 4, { role: 'user' }),
      row('earlier', 3)
    ])
    expect(replies.map(({ itemId, settled }) => [itemId, settled])).toEqual([
      ['earlier', true],
      ['later', true],
      ['streaming', false]
    ])
  })
})
