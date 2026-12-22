import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initOf } from './bridge-host-exchange.test-fixture'
import {
  BrowserScreencastOpcode,
  type BrowserScreencastFrame
} from '../transport/browser-screencast-protocol'
// wrapped rather than replaced, so frames still decode through the page's own decoder
const encodes = vi.hoisted(() => ({ count: 0 }))
vi.mock('./bridge/bridge-screencast-encoder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./bridge/bridge-screencast-encoder')>()
  return {
    ...actual,
    encodeBridgeScreencastFrame: (
      frame: Parameters<typeof actual.encodeBridgeScreencastFrame>[0]
    ) => {
      encodes.count += 1
      return actual.encodeBridgeScreencastFrame(frame)
    }
  }
})

import { decodeBridgeScreencastFrame } from './bridge/bridge-screencast-binary'
import { BRIDGE_MAX_MESSAGE_BYTES } from './bridge/bridge-caps'
import { BRIDGE_MAX_UNACKED_FRAMES } from './bridge-host-subscriptions'
import { clientFrame } from './bridge-host-test-fakes'
import { harness, ID, OTHER, type Harness } from './bridge-host-test-harness'

beforeEach(() => {
  encodes.count = 0
})

const SCREENCAST = 'browser.screencast'

function screencastSubscribe(id: string, wantsBinary?: boolean): string {
  return clientFrame({
    type: 'subscribe',
    id,
    method: SCREENCAST,
    params: { worktree: 'id:w', page: 'p' },
    ...(wantsBinary === undefined ? {} : { wantsBinary })
  })
}

function frame(seq: number, image: Uint8Array): BrowserScreencastFrame {
  return {
    opcode: BrowserScreencastOpcode.Frame,
    seq,
    format: 'jpeg',
    metadata: { deviceWidth: 390, deviceHeight: 712, imageWidth: 975, imageHeight: 609 },
    image
  }
}

const IMAGE = Uint8Array.from({ length: 512 }, (_, index) => (index * 31 + 7) & 0xff)

const LANE = ['navigate', 'screencastBinary']
const NO_LANE = ['navigate', 'storage']

/** A host with one screencast subscribed, binary unless the case says otherwise. */
function openStream(wantsBinary: boolean | undefined, routeGrants?: readonly string[]): Harness {
  const bridge = harness({ ready: true, routeGrants })
  bridge.host.receive(screencastSubscribe(ID, wantsBinary))
  return bridge
}

function openBinary(): Harness {
  return openStream(true)
}

function emit(bridge: Harness, seq: number, image = IMAGE, stream = 0): void {
  bridge.client.streams[stream]?.emitBinary?.(frame(seq, image))
}

function framesOf(bridge: Harness, type: 'event' | 'end' | 'error') {
  return bridge.frames().filter((message) => message.type === type)
}

function eventSeqs(bridge: Harness): unknown[] {
  return bridge.frames().flatMap((message) => (message.type === 'event' ? [message.seq] : []))
}

function cancel(bridge: Harness): void {
  bridge.host.receive(clientFrame({ type: 'cancel', id: ID, target: 'subscription' }))
}

describe('the host asks for binary only when the page did', () => {
  it.each([
    ['a plain subscribe', undefined],
    ['wantsBinary false', false]
  ])('hands the client no binary listener for %s', (_name, wantsBinary) => {
    expect(openStream(wantsBinary).client.streams[0]?.emitBinary).toBeNull()
  })

  it('hands the client a binary listener when the page asked for one', () => {
    expect(openBinary().client.streams[0]?.emitBinary).toBeInstanceOf(Function)
  })
})

describe('a binary frame crosses as the event the page decodes', () => {
  it('reconstructs the frame the native listener was handed', () => {
    const bridge = openBinary()
    emit(bridge, 41)
    const event = bridge.last()
    expect(event).toMatchObject({ v: 1, type: 'event', id: ID, seq: 1 })
    const binary = 'binary' in event ? event.binary : null
    expect(binary).not.toBeNull()
    expect(binary === null ? null : decodeBridgeScreencastFrame(binary)).toEqual({
      ...frame(41, IMAGE),
      b64: binary?.b64
    })
  })

  // the page acks by event seq, so binary and JSON events share one ledger
  it('shares one seq sequence with the JSON events of the same stream', () => {
    const bridge = openBinary()
    bridge.client.streams[0]?.emit({ type: 'ready' })
    emit(bridge, 0)
    bridge.client.streams[0]?.emit({ type: 'ready' })
    expect(eventSeqs(bridge)).toEqual([1, 2, 3])
  })

  it('delivers nothing for a stream the page already cancelled', () => {
    const bridge = openBinary()
    const emitBinary = bridge.client.streams[0]?.emitBinary
    cancel(bridge)
    emitBinary?.(frame(1, IMAGE))
    expect(framesOf(bridge, 'event')).toEqual([])
  })
})

// a hole in a screencast is invisible, a hole in a JSON transcript is not
describe('an over-cap frame drops on the binary lane and ends the stream on the JSON one', () => {
  /** Encoded to 666,668 base64 chars, which is over `BRIDGE_MAX_MESSAGE_BYTES`. */
  const OVERSIZED = new Uint8Array(500_000)
  const OVERSIZED_FRAME_BYTES = 666_668 + 194

  it('drops a binary frame over the frame cap and keeps the stream open', () => {
    const bridge = openBinary()
    emit(bridge, 1, OVERSIZED)
    expect(framesOf(bridge, 'end')).toEqual([])
    emit(bridge, 2)
    expect(framesOf(bridge, 'event')).toHaveLength(1)
    expect(bridge.client.streams[0]?.unsubscribes).toBe(0)
  })

  it('ends a JSON event over the same cap with overflow, as it always has', () => {
    const bridge = openBinary()
    bridge.client.streams[0]?.emit('z'.repeat(BRIDGE_MAX_MESSAGE_BYTES))
    expect(bridge.last()).toEqual({ v: 1, type: 'end', id: ID, reason: 'overflow' })
    expect(bridge.client.streams[0]?.unsubscribes).toBe(1)
  })

  it('does not spend a seq on a frame it dropped', () => {
    const bridge = openBinary()
    emit(bridge, 1)
    emit(bridge, 2, OVERSIZED)
    emit(bridge, 3)
    expect(eventSeqs(bridge)).toEqual([1, 2])
  })

  it('drops rather than ends when the unacked frame window is full', () => {
    const bridge = openBinary()
    for (let index = 0; index < BRIDGE_MAX_UNACKED_FRAMES + 4; index += 1) {
      emit(bridge, index)
    }
    expect(framesOf(bridge, 'event')).toHaveLength(BRIDGE_MAX_UNACKED_FRAMES)
    expect(framesOf(bridge, 'end')).toEqual([])
    bridge.host.receive(clientFrame({ type: 'ack', id: ID, seq: BRIDGE_MAX_UNACKED_FRAMES }))
    emit(bridge, 999)
    expect(framesOf(bridge, 'event')).toHaveLength(BRIDGE_MAX_UNACKED_FRAMES + 1)
  })

  it('counts every dropped frame and reports the running total', () => {
    const bridge = openBinary()
    emit(bridge, 1, OVERSIZED)
    emit(bridge, 2, OVERSIZED)
    expect(bridge.droppedBinaryFrames).toEqual([1, 2])
  })

  it('keeps counting across a second subscription on the same host', () => {
    const bridge = openBinary()
    emit(bridge, 1, OVERSIZED)
    cancel(bridge)
    bridge.host.receive(screencastSubscribe(OTHER, true))
    emit(bridge, 1, OVERSIZED, 1)
    expect(bridge.droppedBinaryFrames).toEqual([1, 2])
    expect(bridge.diagnostics.filter((entry) => entry.kind === 'binary-frame-dropped')).toEqual([
      { kind: 'binary-frame-dropped', id: ID, bytes: OVERSIZED_FRAME_BYTES, dropped: 1 },
      { kind: 'binary-frame-dropped', id: OTHER, bytes: OVERSIZED_FRAME_BYTES, dropped: 1 }
    ])
  })
})

describe('the binary lane is served only to a route granted it', () => {
  it('hands the client a binary listener when the route was granted the lane', () => {
    expect(openStream(true, LANE).client.streams[0]?.emitBinary).toBeInstanceOf(Function)
  })

  it('hands it none when the route was not, and still opens the stream', () => {
    const bridge = openStream(true, NO_LANE)
    expect(bridge.client.streams[0]?.emitBinary).toBeNull()
    bridge.client.streams[0]?.emit({ type: 'ready' })
    expect(framesOf(bridge, 'event')).toHaveLength(1)
    expect(framesOf(bridge, 'error')).toEqual([])
  })

  it('reports the ungranted ask as a diagnostic and changes nothing on the wire', () => {
    const bridge = openStream(true, NO_LANE)
    expect(bridge.diagnostics).toEqual([{ kind: 'binary-lane-refused', id: ID }])
    expect(framesOf(bridge, 'error')).toEqual([])
  })

  it.each([
    ['a page that never asked for the lane', undefined, NO_LANE],
    ['a route that was granted the lane', true, LANE]
  ])('says nothing about %s', (_name, wantsBinary, grants) => {
    expect(openStream(wantsBinary, grants).diagnostics).toEqual([])
  })

  it('offers the lane in init exactly when it will serve it', () => {
    const nativeOf = (routeGrants: readonly string[]): readonly string[] =>
      initOf(harness({ ready: true, routeGrants })).grants.native
    expect(nativeOf(LANE)).toContain('screencastBinary')
    expect(nativeOf(NO_LANE)).not.toContain('screencastBinary')
  })
})

describe('a frame the window cannot carry is never encoded', () => {
  it('encodes nothing once the unacked window is full, and still counts the drops', () => {
    const bridge = openBinary()
    for (let index = 0; index < BRIDGE_MAX_UNACKED_FRAMES; index += 1) {
      emit(bridge, index)
    }
    expect(encodes.count).toBe(BRIDGE_MAX_UNACKED_FRAMES)
    encodes.count = 0
    for (let index = 0; index < 10; index += 1) {
      emit(bridge, 1000 + index)
    }
    expect(encodes.count).toBe(0)
    expect(bridge.droppedBinaryFrames).toHaveLength(10)
  })

  it('encodes nothing for a frame that cannot fit the envelope at any size', () => {
    const bridge = openBinary()
    emit(bridge, 1, new Uint8Array(500_000))
    expect(encodes.count).toBe(0)
    expect(bridge.droppedBinaryFrames).toEqual([1])
  })

  it('still encodes the frames it can carry', () => {
    const bridge = openBinary()
    emit(bridge, 1)
    emit(bridge, 2)
    expect(encodes.count).toBe(2)
    expect(framesOf(bridge, 'event')).toHaveLength(2)
  })
})
