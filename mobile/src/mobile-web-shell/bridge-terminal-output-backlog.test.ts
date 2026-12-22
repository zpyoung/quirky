import { describe, expect, it } from 'vitest'
import { BRIDGE_MAX_MESSAGE_BYTES } from './bridge/bridge-caps'
import { readBridgeHostMessage, type BridgeHostMessage } from './bridge/bridge-envelope'
import {
  BRIDGE_ACK_INTERVAL_BYTES,
  BRIDGE_ACK_INTERVAL_FRAMES
} from './bridge/bridge-client-subscriptions'
import { clientFrame } from './bridge-host-test-fakes'
import { harness, ID, OTHER, type Harness } from './bridge-host-test-harness'
import { manualTimers, type ManualTimers } from './bridge-terminal-backlog-timers.test-fixture'
import { TERMINAL_STREAM_MAX_PENDING_BYTES } from './bridge-terminal-output-backlog'
import { mobileTerminalSnapshotByteBudget } from '../session/terminal-snapshot-byte-budget.web'

// frame sizes follow the host batcher and chunker; the page's drain rate was measured on xterm
const TERMINAL_STREAM_CHUNK_BYTES = 48 * 1024

const PAGE_DRAIN_BYTES_PER_SECOND = 2.2 * 1024 * 1024

const TRANSCRIPT_BYTES = 5 * 1024 * 1024

function plainChunk(index: number): string {
  return `${String(index).padStart(6, '0')} `.repeat(Math.floor(TERMINAL_STREAM_CHUNK_BYTES / 7))
}

function colouredChunk(index: number): string {
  // `grep --color` output, where every ESC costs six bytes as JSON
  const cell = `\u001b[01;31m\u001b[K${index % 10}\u001b[m\u001b[K`
  return cell.repeat(Math.floor(TERMINAL_STREAM_CHUNK_BYTES / cell.length))
}

function transcript(chunkOf: (index: number) => string): string[] {
  const chunks: string[] = []
  let bytes = 0
  for (let index = 0; bytes < TRANSCRIPT_BYTES; index += 1) {
    const chunk = chunkOf(index)
    chunks.push(chunk)
    bytes += chunk.length
  }
  return chunks
}

/** A terminal (unless `method` says otherwise) subscribed under each id on a manual clock. */
function subscribed(
  ids: readonly string[] = [ID],
  method = 'terminal.subscribe'
): Harness & { timers: ManualTimers } {
  const timers = manualTimers()
  const bridge = harness({ ready: true, terminalTimers: timers })
  for (const id of ids) {
    bridge.host.receive(clientFrame({ type: 'subscribe', id, method, params: { terminal: 't' } }))
  }
  return Object.assign(bridge, { timers })
}

function emitData(bridge: Harness, chunk: string, times = 1, stream = 0): void {
  for (let index = 0; index < times; index += 1) {
    bridge.client.streams[stream].emit({ type: 'data', streamId: stream + 1, chunk })
  }
}

function eventsOf(bridge: Harness, id = ID) {
  return bridge.frames().filter((frame) => frame.type === 'event' && frame.id === id)
}

function endsOf(bridge: Harness, id = ID) {
  return bridge.frames().filter((frame) => frame.type === 'end' && frame.id === id)
}

function payloadField(frame: BridgeHostMessage, field: 'chunk' | 'type'): unknown {
  const payload = 'payload' in frame ? frame.payload : null
  return payload !== null && typeof payload === 'object'
    ? (Object.getOwnPropertyDescriptor(payload, field)?.value ?? null)
    : null
}

function ackLast(bridge: Harness): boolean {
  const last = eventsOf(bridge).at(-1)
  if (last === undefined || last.type !== 'event') {
    return false
  }
  bridge.host.receive(clientFrame({ type: 'ack', id: ID, seq: last.seq }))
  return true
}

/**
 * One transcript through the real ledger, against a page that drains in simulated time and acks on
 * the real intervals and at no other moment.
 */
function replay(chunks: readonly string[], method?: string) {
  const bridge = subscribed([ID], method)
  const delivered: string[] = []
  let readFrames = 0
  let unreadFrames = 0
  let unreadBytes = 0
  let drainCreditBytes = 0

  const events: { frame: BridgeHostMessage; bytes: number }[] = []
  let postedCursor = 0
  let largestFrameBytes = 0
  let ended = false

  const readPosted = (): void => {
    for (const json of bridge.posted.slice(postedCursor)) {
      const read = readBridgeHostMessage(json)
      if (!read.ok) {
        throw new Error(`the page would refuse this frame: ${read.refusal}`)
      }
      postedCursor += 1
      const frame = read.message
      const bytes = JSON.stringify(frame).length
      largestFrameBytes = Math.max(largestFrameBytes, bytes)
      if (frame.type === 'event' && frame.id === ID) {
        events.push({ frame, bytes })
      }
      if (frame.type === 'end' && frame.id === ID) {
        ended = true
      }
    }
  }

  /** One frame off the page's queue, or false when it has caught up. */
  const readOne = (): boolean => {
    readPosted()
    const event = events[readFrames]
    if (event === undefined || event.frame.type !== 'event') {
      return false
    }
    const { frame, bytes } = event
    readFrames += 1
    const chunk = payloadField(event.frame, 'chunk')
    if (typeof chunk === 'string') {
      delivered.push(chunk)
      drainCreditBytes -= chunk.length
    }
    unreadFrames += 1
    unreadBytes += bytes
    if (unreadFrames >= BRIDGE_ACK_INTERVAL_FRAMES || unreadBytes >= BRIDGE_ACK_INTERVAL_BYTES) {
      unreadFrames = 0
      unreadBytes = 0
      bridge.host.receive(clientFrame({ type: 'ack', id: ID, seq: frame.seq }))
    }
    return true
  }

  for (const chunk of chunks) {
    emitData(bridge, chunk)
    // one chunk is about 5 ms of the host's wall clock
    drainCreditBytes += (PAGE_DRAIN_BYTES_PER_SECOND * 5) / 1000
    while (drainCreditBytes > 0 && readOne()) {
      // the page reads until its time is spent
    }
  }
  while (readOne()) {
    // then catches up with no producer in front of it
  }
  readPosted()
  return { delivered, largestFrameBytes, frames: events.length, ended }
}

describe.each([
  ['a plain 5 MB cat', transcript(plainChunk)],
  ['grep --color over the same file', transcript(colouredChunk)]
])('%s, against a page draining at 2.2 MiB/s', (_label, chunks) => {
  // control: the same timeline on a method the hold rule is not keyed to
  it('is what the byte window kills, which is the defect', () => {
    const other = replay(chunks, 'session.tabs.subscribe')
    expect(other.ended).toBe(true)
    expect(other.delivered.length).toBeLessThan(chunks.length)
  })

  it('lives, with every byte delivered in order', () => {
    const run = replay(chunks)
    expect(run.ended).toBe(false)
    expect(run.delivered.join('')).toBe(chunks.join(''))
    expect(run.frames).toBeLessThan(chunks.length)
    expect(run.largestFrameBytes).toBeLessThanOrEqual(BRIDGE_MAX_MESSAGE_BYTES)
  })
})

describe('the two ends a held terminal stream has', () => {
  function expectOneBacklogEnd(bridge: Harness, ended: string) {
    expect(endsOf(bridge)).toEqual([expect.objectContaining({ reason: 'overflow' })])
    const reports = bridge.diagnostics.filter((entry) => entry.kind === 'terminal-backlog')
    expect(reports).toEqual([expect.objectContaining({ ended })])
    return reports[0]
  }

  it('ends once when the page has acked nothing for the silence bound', () => {
    const bridge = subscribed()
    emitData(bridge, 'x'.repeat(64 * 1024), 200)
    expect(bridge.timers.pending()).toBe(1)
    expect(bridge.frames().some((frame) => frame.type === 'end')).toBe(false)
    bridge.timers.fire()
    expectOneBacklogEnd(bridge, 'ack-silence')
  })

  it('ends once when the backlog passes the ceiling, and says how far it got', () => {
    const bridge = subscribed()
    const chunk = 'y'.repeat(512 * 1024)
    emitData(bridge, chunk, Math.ceil(TERMINAL_STREAM_MAX_PENDING_BYTES / chunk.length) + 16)
    expect(expectOneBacklogEnd(bridge, 'pending-ceiling')).toHaveProperty('peakPendingBytes')
  })

  // holding it would only postpone the same verdict: the page's reader would refuse it
  it('still ends on one event over the frame cap, which is C0.3 and is not slowness', () => {
    const bridge = subscribed()
    emitData(bridge, 'z'.repeat(BRIDGE_MAX_MESSAGE_BYTES + 1))
    expect(endsOf(bridge)).toEqual([expect.objectContaining({ reason: 'overflow' })])
  })
})

/** Past the frame window (256) on count, so output is held without megabytes of string work. */
const SMALL_CHUNK = 'x'.repeat(1024)
const OVER_FRAME_WINDOW = 300

function heldTerminal(ids?: readonly string[]) {
  const bridge = subscribed(ids)
  emitData(bridge, SMALL_CHUNK, OVER_FRAME_WINDOW)
  return bridge
}

describe('a held terminal stream that has caught up', () => {
  // armed must mean waiting on the page, or an idle terminal dies between commands
  it('does not die on the silence bound once its queue is empty', () => {
    const bridge = heldTerminal()
    expect(bridge.timers.pending()).toBe(1)
    const deliveredBytes = (): number =>
      eventsOf(bridge).reduce((total, frame) => {
        const chunk = payloadField(frame, 'chunk')
        return typeof chunk === 'string' ? total + chunk.length : total
      }, 0)
    // acks stop at the one that completes delivery: an extra one would clear the clock by accident
    const total = OVER_FRAME_WINDOW * SMALL_CHUNK.length
    for (let pass = 0; pass < 2_000 && deliveredBytes() < total; pass += 1) {
      if (!ackLast(bridge)) {
        break
      }
    }
    expect(deliveredBytes()).toBe(total)
    expect(bridge.timers.pending()).toBe(0)
    bridge.timers.fire()
    expect(bridge.frames().some((frame) => frame.type === 'end')).toBe(false)
  })
})

describe('the cases the rulings name', () => {
  it('keeps one backlog per subscription, so a busy terminal cannot end a quiet one', () => {
    const bridge = heldTerminal([ID, OTHER])
    emitData(bridge, 'quiet', 1, 1)
    expect(eventsOf(bridge, OTHER)).toHaveLength(1)
    expect(endsOf(bridge, OTHER)).toEqual([])
  })

  it('posts nothing for a stream the page unsubscribed while its backlog was full', () => {
    const bridge = heldTerminal()
    bridge.host.receive(clientFrame({ type: 'cancel', id: ID, target: 'subscription' }))
    const after = bridge.frames().length
    emitData(bridge, SMALL_CHUNK)
    bridge.host.receive(clientFrame({ type: 'ack', id: ID, seq: 1 }))
    expect(bridge.frames()).toHaveLength(after)
    expect(bridge.timers.pending()).toBe(0)
  })

  it('posts nothing after an end, however much was still held', () => {
    const bridge = heldTerminal()
    bridge.timers.fire()
    expect(endsOf(bridge)).toHaveLength(1)
    const after = bridge.frames().length
    bridge.host.receive(clientFrame({ type: 'ack', id: ID, seq: 1 }))
    emitData(bridge, 'more')
    expect(bridge.frames()).toHaveLength(after)
  })

  // concatenating across a resize would deliver bytes the reader should have applied after it
  it('breaks a merge run on a payload that is not output, and keeps the order', () => {
    const bridge = heldTerminal()
    bridge.client.streams[0].emit({ type: 'resized', streamId: 1, cols: 80, rows: 24 })
    emitData(bridge, 'after-the-resize')
    for (let pass = 0; pass < 2_000; pass += 1) {
      const before = bridge.frames().length
      if (!ackLast(bridge) || bridge.frames().length === before) {
        break
      }
    }
    const kinds = eventsOf(bridge).map((frame) => payloadField(frame, 'type'))
    const resizeAt = kinds.indexOf('resized')
    expect(resizeAt).toBeGreaterThan(0)
    expect(kinds.slice(resizeAt + 1)).toContain('data')
    expect(bridge.frames().some((frame) => frame.type === 'end')).toBe(false)
  })
})

// the page asks the host for a snapshot no larger than this, and here is the side enforcing it
describe('a snapshot payload at the budget the page asks for', () => {
  function post(payloadBytes: number): Harness {
    const bridge = subscribed()
    const skeleton = JSON.stringify({ type: 'scrollback', streamId: 1, serialized: '' }).length
    const serialized = 'x'.repeat(payloadBytes - skeleton)
    const payload = { type: 'scrollback', streamId: 1, serialized }
    expect(JSON.stringify(payload)).toHaveLength(payloadBytes)
    bridge.client.streams[0].emit(payload)
    return bridge
  }

  // the budget assumes the widest id and seq, so a real first frame has a little room to spare
  it('is delivered, and the frame it makes is inside the cap with little room', () => {
    const bridge = post(mobileTerminalSnapshotByteBudget() ?? 0)
    expect(eventsOf(bridge)).toHaveLength(1)
    expect(bridge.frames().some((frame) => frame.type === 'end')).toBe(false)
    const frame = bridge.posted[bridge.posted.length - 1]
    expect(frame.length).toBeLessThanOrEqual(BRIDGE_MAX_MESSAGE_BYTES)
    expect(BRIDGE_MAX_MESSAGE_BYTES - frame.length).toBeLessThan(64)
  })

  it('ends the stream on a payload the cap cannot hold, which is why the host trims', () => {
    expect(endsOf(post(BRIDGE_MAX_MESSAGE_BYTES))).toEqual([
      { v: 1, type: 'end', id: ID, reason: 'overflow' }
    ])
  })
})
