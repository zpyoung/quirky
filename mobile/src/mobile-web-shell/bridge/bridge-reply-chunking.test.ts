import { describe, expect, it } from 'vitest'
import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_PENDING_REQUESTS,
  BRIDGE_MAX_REPLY_BYTES,
  BRIDGE_MAX_REPLY_PARTS,
  utf8ByteLength
} from './bridge-caps'
import {
  BRIDGE_PROTOCOL_VERSION,
  readBridgeHostMessage,
  type BridgeReplyMessage,
  type BridgeReplyPayload
} from './bridge-envelope'
import {
  BridgeReplyAssembler,
  splitBridgeReply,
  type BridgeReplySplit
} from './bridge-reply-chunking'

const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const OTHER_ID = 'BBBBBBBBBBBBBBBBBBBBBB'
const WORST_ESCAPING_CHARACTER = String.fromCharCode(1)

function payloadOf(result: unknown): BridgeReplyPayload {
  return { id: 'r1', ok: true, result, _meta: { runtimeId: 'runtime-a' } }
}

function part(i: number, of: number, chunk: string, id = ID): BridgeReplyMessage {
  return { v: BRIDGE_PROTOCOL_VERSION, type: 'reply', id, part: { i, of }, chunk }
}

function framesOf(split: BridgeReplySplit): BridgeReplyMessage[] {
  if (!split.ok) {
    throw new Error(`expected a split, got ${split.refusal}`)
  }
  return split.frames
}

const ASTRAL = String.fromCodePoint(0x1f600)
const LONE_HIGH_SURROGATE = String.fromCharCode(0xd800)

/** A payload whose serialized form is exactly the ceiling, `ASTRAL` all the way to the last bytes. */
function ceilingPayload(): BridgeReplyPayload {
  const overhead = JSON.stringify(payloadOf('')).length
  const pairs = Math.floor((BRIDGE_MAX_REPLY_BYTES - overhead) / 4)
  const padding = BRIDGE_MAX_REPLY_BYTES - overhead - pairs * 4
  return payloadOf(ASTRAL.repeat(pairs) + 'x'.repeat(padding))
}

/** Feeds frames in the given order and returns the assembler's answer to the last one. */
function assemble(frames: BridgeReplyMessage[]): ReturnType<BridgeReplyAssembler['accept']> {
  const assembler = new BridgeReplyAssembler()
  let answer: ReturnType<BridgeReplyAssembler['accept']> = { status: 'pending' }
  for (const frame of frames) {
    answer = assembler.accept(frame)
  }
  return answer
}

type Answer = ReturnType<BridgeReplyAssembler['accept']>

const PENDING = { status: 'pending' } as const
const FULL_CHUNK = 'x'.repeat(BRIDGE_MAX_MESSAGE_BYTES)
/** What is left under the ceiling after twelve full chunks. */
const CEILING_REMAINDER = BRIDGE_MAX_REPLY_BYTES - 12 * BRIDGE_MAX_MESSAGE_BYTES
/** A whole set of parts for one reply, sized so the reply totals exactly the ceiling. */
const BIG_REPLY = payloadOf('x'.repeat(1_500_000))

function failed(refusal: string) {
  return { status: 'failed', refusal }
}

function idAt(index: number): string {
  return `id${String(index).padStart(20, '0')}`
}

function complete(payload: BridgeReplyPayload) {
  return { status: 'complete', payload }
}

function whole(payload: BridgeReplyPayload): BridgeReplyMessage {
  return { v: BRIDGE_PROTOCOL_VERSION, type: 'reply', id: ID, payload }
}

function roundTrip(payload: BridgeReplyPayload): Answer {
  return assemble(framesOf(splitBridgeReply(ID, payload)))
}

function accept(assembler: BridgeReplyAssembler, frames: BridgeReplyMessage[]): void {
  for (const frame of frames) {
    expect(assembler.accept(frame)).toEqual(PENDING)
  }
}

/** Splits `serialized` one code unit into its first astral pair. */
function cutInsidePair(serialized: string): BridgeReplyMessage[] {
  const cut = serialized.indexOf(ASTRAL) + 1
  return [part(0, 2, serialized.slice(0, cut)), part(1, 2, serialized.slice(cut))]
}

function expectFramesUnderCap(frames: BridgeReplyMessage[]): void {
  for (const frame of frames) {
    expect(utf8ByteLength(JSON.stringify(frame))).toBeLessThanOrEqual(BRIDGE_MAX_MESSAGE_BYTES)
  }
}

describe('splitBridgeReply', () => {
  it('leaves a reply that fits in one frame unchunked', () => {
    const payload = payloadOf({ worktrees: ['a', 'b'] })
    const frames = framesOf(splitBridgeReply(ID, payload))
    expect(frames).toEqual([whole(payload)])
  })

  it('chunks a reply over the frame cap', () => {
    const frames = framesOf(splitBridgeReply(ID, payloadOf('x'.repeat(1_500_000))))
    expect(frames.length).toBeGreaterThan(2)
    expect(frames.map((frame) => ('part' in frame ? frame.part.i : -1))).toEqual(
      frames.map((_, index) => index)
    )
  })

  it('splits the worst reply the ceiling admits into fewer parts than the schema allows', () => {
    const empty = payloadOf('')
    const backslashes = Math.floor((BRIDGE_MAX_REPLY_BYTES - JSON.stringify(empty).length) / 2)
    const payload = payloadOf('\\'.repeat(backslashes))
    expect(utf8ByteLength(JSON.stringify(payload))).toBeLessThanOrEqual(BRIDGE_MAX_REPLY_BYTES)
    expect(utf8ByteLength(JSON.stringify(payload))).toBeGreaterThan(BRIDGE_MAX_REPLY_BYTES - 4)
    const frames = framesOf(splitBridgeReply(ID, payload))
    expect(frames.length).toBe(26)
    expect(BRIDGE_MAX_REPLY_PARTS).toBeGreaterThan(frames.length)
    expectFramesUnderCap(frames)
    for (const frame of frames) {
      expect(readBridgeHostMessage(JSON.stringify(frame)).ok).toBe(true)
    }
  })

  it('never cuts a frame inside a surrogate pair, at any cut parity', () => {
    for (let padding = 0; padding < 4; padding += 1) {
      const payload = payloadOf(`${'x'.repeat(padding)}${ASTRAL.repeat(1_000_000)}`)
      const frames = framesOf(splitBridgeReply(ID, payload))
      expect(frames.length).toBeGreaterThan(2)
      for (const frame of frames) {
        const chunk = 'part' in frame ? frame.chunk : ''
        const first = chunk.charCodeAt(0)
        const last = chunk.charCodeAt(chunk.length - 1)
        expect([
          padding,
          first >= 0xdc00 && first <= 0xdfff,
          last >= 0xd800 && last <= 0xdbff
        ]).toEqual([padding, false, false])
      }
    }
  })

  it.each([
    ['a reply of exactly the ceiling, cuts and all', ceilingPayload()],
    ['lone surrogates that fit', payloadOf(LONE_HIGH_SURROGATE.repeat(200_000))]
  ])('round-trips %s', (_name, payload) => {
    expect(roundTrip(payload)).toEqual(complete(payload))
  })

  it.each([
    [
      'a lone-surrogate reply, escaped six times over the ceiling',
      LONE_HIGH_SURROGATE.repeat(BRIDGE_MAX_REPLY_BYTES / 6)
    ],
    ['a reply one byte over the ceiling', 'x'.repeat(BRIDGE_MAX_REPLY_BYTES + 1)]
  ])('refuses %s rather than splitting it', (_name, result) => {
    expect(splitBridgeReply(ID, payloadOf(result))).toEqual({
      ok: false,
      refusal: 'reply-too-large'
    })
  })

  it('stays under the frame cap when every byte escapes to six', () => {
    const payload = payloadOf(WORST_ESCAPING_CHARACTER.repeat(1_300_000))
    const frames = framesOf(splitBridgeReply(ID, payload))
    expect(frames.length).toBeLessThanOrEqual(BRIDGE_MAX_REPLY_PARTS)
    expectFramesUnderCap(frames)
  })
})

describe('round trip', () => {
  it.each([
    ['a small reply', payloadOf({ ok: 1 })],
    ['a reply spanning several frames', BIG_REPLY],
    ['a reply of astral characters', payloadOf('\u{1f600}'.repeat(400_000))],
    ['a reply of control characters', payloadOf(WORST_ESCAPING_CHARACTER.repeat(1_300_000))],
    ['a reply of mixed widths', payloadOf(`${'é'.repeat(300_000)}${'中'.repeat(300_000)}`)]
  ])('reassembles %s byte for byte', (_name, payload) => {
    expect(roundTrip(payload)).toEqual(complete(payload))
  })

  it('restores a surrogate pair that was cut in half between two frames', () => {
    const head = '{"id":"r1","ok":true,"result":"\ud83d'
    const tail = '\ude00","_meta":{"runtimeId":"runtime-a"}}'
    expect(JSON.parse(JSON.stringify(head))).toBe(head)
    expect(assemble([part(0, 2, head), part(1, 2, tail)])).toEqual(complete(payloadOf('\u{1f600}')))
  })

  it('round-trips an astral payload at every cut parity', () => {
    for (let padding = 0; padding < 4; padding += 1) {
      const payload = payloadOf(`${'x'.repeat(padding)}${'\u{1f600}'.repeat(400_000)}`)
      expect(roundTrip(payload)).toEqual(complete(payload))
    }
  })

  it('reassembles frames that arrive out of order', () => {
    const frames = framesOf(splitBridgeReply(ID, BIG_REPLY))
    const reversed: BridgeReplyMessage[] = []
    for (const frame of frames) {
      reversed.unshift(frame)
    }
    expect(assemble(reversed)).toEqual(complete(BIG_REPLY))
  })

  it('keeps two replies apart while both are in flight', () => {
    const second = payloadOf('y'.repeat(1_500_000))
    const firstFrames = framesOf(splitBridgeReply(ID, BIG_REPLY))
    const secondFrames = framesOf(splitBridgeReply(OTHER_ID, second))
    const assembler = new BridgeReplyAssembler()
    accept(assembler, [...firstFrames.slice(0, -1), ...secondFrames.slice(0, -1)])
    expect(assembler.accept(secondFrames.at(-1) ?? part(0, 1, ''))).toEqual(complete(second))
    expect(assembler.accept(firstFrames.at(-1) ?? part(0, 1, ''))).toEqual(complete(BIG_REPLY))
  })
})

describe('BridgeReplyAssembler refusals', () => {
  it('stays pending while a part is missing', () => {
    accept(new BridgeReplyAssembler(), [part(0, 3, '{"id"'), part(2, 3, '}')])
  })

  it.each([
    ['a part index that arrived already', [part(0, 2, 'a')], part(0, 2, 'a'), 'duplicate-part'],
    [
      'a part whose count disagrees with the parts already held',
      [part(0, 2, 'a')],
      part(1, 3, 'b'),
      'inconsistent-part'
    ],
    ['a part index that is not inside its own count', [], part(2, 2, 'a'), 'inconsistent-part'],
    [
      'parts that do not reassemble into JSON',
      [part(0, 2, '{"id":')],
      part(1, 2, 'not json'),
      'malformed-json'
    ],
    [
      'parts that reassemble into something that is not a reply',
      [part(0, 2, '{"id":"r1",')],
      part(1, 2, '"ok":true}'),
      'unrecognised-message'
    ]
  ])('refuses %s', (_name, held, last, refusal) => {
    const assembler = new BridgeReplyAssembler()
    accept(assembler, held)
    expect(assembler.accept(last)).toEqual(failed(refusal))
  })

  it('keeps a refused id refused, so a sender cannot start over on the next part', () => {
    const assembler = new BridgeReplyAssembler()
    assembler.accept(part(0, 3, '{"id"'))
    expect(assembler.accept(part(0, 3, '{"id"'))).toEqual(failed('duplicate-part'))
    const payload = payloadOf('small')
    const serialized = JSON.stringify(payload)
    for (const index of [0, 1, 2]) {
      expect(assembler.accept(part(index, 3, serialized.slice(index * 5, index * 5 + 5)))).toEqual(
        failed('duplicate-part')
      )
    }
    expect(assembler.accept(whole(payload))).toEqual(failed('duplicate-part'))
    assembler.discard(ID)
    expect(assembler.accept(part(0, 3, '{"id"'))).toEqual(PENDING)
  })

  it('refuses every later part of a reply that went past the ceiling', () => {
    const assembler = new BridgeReplyAssembler()
    let answer: Answer = PENDING
    for (let index = 0; index < 20; index += 1) {
      answer = assembler.accept(part(index, 20, FULL_CHUNK))
    }
    expect(answer).toEqual(failed('reply-too-large'))
  })

  /** A pending reply under every id a page could have in flight. */
  function filled(): BridgeReplyAssembler {
    const assembler = new BridgeReplyAssembler()
    for (let index = 0; index < BRIDGE_MAX_PENDING_REQUESTS; index += 1) {
      accept(assembler, [part(0, 2, 'a', idAt(index))])
    }
    return assembler
  }

  it('holds no more half-assembled replies than there can be requests in flight', () => {
    const assembler = filled()
    const overflowing = idAt(BRIDGE_MAX_PENDING_REQUESTS)
    expect(assembler.accept(part(0, 2, 'a', overflowing))).toEqual(failed('too-many-pending'))
    expect(assembler.accept(part(1, 2, 'b', idAt(0)))).toEqual(failed('malformed-json'))
    assembler.discard(overflowing)
    expect(assembler.accept(part(0, 2, 'a', overflowing))).toEqual(PENDING)
  })

  it('frees a slot when the page discards an id it abandoned', () => {
    const assembler = filled()
    assembler.discard(idAt(3))
    accept(assembler, [part(0, 2, 'a', idAt(BRIDGE_MAX_PENDING_REQUESTS))])
  })

  it('refuses the part that would push every reply in flight past the aggregate', () => {
    const assembler = new BridgeReplyAssembler()
    // four replies held to exactly the per-reply ceiling is exactly the aggregate
    for (let id = 0; id < 4; id += 1) {
      for (let index = 0; index < 12; index += 1) {
        accept(assembler, [part(index, 20, FULL_CHUNK, idAt(id))])
      }
      accept(assembler, [part(12, 20, 'x'.repeat(CEILING_REMAINDER), idAt(id))])
    }
    expect(assembler.accept(part(0, 20, 'x', idAt(4)))).toEqual(failed('too-many-pending'))
    expect(assembler.accept(part(13, 20, 'x', idAt(0)))).toEqual(failed('too-many-pending'))
  })

  it('measures the joined reply, so a pair split across two parts is not counted twice', () => {
    const payload = ceilingPayload()
    expect(assemble(cutInsidePair(JSON.stringify(payload)))).toEqual(complete(payload))
  })

  it('refuses a joined reply past the ceiling whose code units still fit', () => {
    const overhead = JSON.stringify(payloadOf('')).length
    const pairs = Math.floor((BRIDGE_MAX_REPLY_BYTES - overhead) / 4) + 1
    const serialized = JSON.stringify(payloadOf(ASTRAL.repeat(pairs)))
    expect(utf8ByteLength(serialized)).toBeGreaterThan(BRIDGE_MAX_REPLY_BYTES)
    expect(serialized.length).toBeLessThanOrEqual(BRIDGE_MAX_REPLY_BYTES)
    expect(assemble(cutInsidePair(serialized))).toEqual(failed('reply-too-large'))
  })

  it.each([
    ['accepts parts summing to exactly the ceiling', CEILING_REMAINDER, PENDING],
    ['aborts one byte past the ceiling', CEILING_REMAINDER + 1, failed('reply-too-large')]
  ])('%s', (_name, length, expected) => {
    const assembler = new BridgeReplyAssembler()
    for (let index = 0; index < 12; index += 1) {
      accept(assembler, [part(index, 14, FULL_CHUNK)])
    }
    expect(assembler.accept(part(12, 14, 'x'.repeat(length)))).toEqual(expected)
  })

  it('drops a half-assembled reply when the whole one arrives instead', () => {
    const assembler = new BridgeReplyAssembler()
    const payload = payloadOf({ ok: 1 })
    assembler.accept(part(0, 2, '{"id":'))
    expect(assembler.accept(whole(payload))).toEqual(complete(payload))
    accept(assembler, [part(0, 2, '{"id":')])
  })

  it('forgets a reply the page abandoned', () => {
    const assembler = new BridgeReplyAssembler()
    assembler.accept(part(0, 2, 'a'))
    assembler.discard(ID)
    accept(assembler, [part(0, 2, 'a')])
  })

  it('forgets every reply and every refusal when it is cleared for teardown', () => {
    const assembler = new BridgeReplyAssembler()
    assembler.accept(part(0, 2, 'a'))
    expect(assembler.accept(part(0, 2, 'a'))).toEqual(failed('duplicate-part'))
    assembler.accept(part(0, 2, 'a', OTHER_ID))
    assembler.clear()
    accept(assembler, [part(0, 2, 'a'), part(0, 2, 'a', OTHER_ID)])
  })
})
