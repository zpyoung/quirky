import { describe, expect, it } from 'vitest'
import {
  BRIDGE_MAX_DEPTH,
  BRIDGE_MAX_EXTERNAL_LINK_CHARS,
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_METHOD_CHARS,
  BRIDGE_MAX_NODES,
  BRIDGE_MAX_PENDING_REQUESTS,
  BRIDGE_MAX_REPLY_BYTES,
  BRIDGE_MAX_REPLY_PARTS,
  BRIDGE_MAX_SUBSCRIPTIONS,
  isBridgeExternalLinkUrl,
  readBridgeExternalLinkUrl,
  parseBridgeMessage,
  utf8ByteLength
} from './bridge-caps'

/** A JSON document of exactly `bytes` UTF-8 bytes: a quoted run of ASCII. */
function jsonStringOfBytes(bytes: number): string {
  return `"${'x'.repeat(bytes - 2)}"`
}

/** A scalar nested inside `levels - 1` arrays, so the scalar itself sits at `levels`. */
function nestedArrays(levels: number): string {
  return `${'['.repeat(levels - 1)}0${']'.repeat(levels - 1)}`
}

/** An array holding `nodes - 1` scalars, so the array and its values total `nodes`. */
function arrayOfNodes(nodes: number): string {
  return `[${Array.from({ length: nodes - 1 }, () => '0').join(',')}]`
}

const OK = { ok: true }
const OVERSIZED = { ok: false, refusal: 'oversized' }
const MALFORMED = { ok: false, refusal: 'malformed-json' }
const TOO_DEEP = { ok: false, refusal: 'too-deep' }
const TOO_MANY_NODES = { ok: false, refusal: 'too-many-nodes' }

describe('utf8ByteLength', () => {
  const encoded = (sample: string): number => new TextEncoder().encode(sample).length

  it('agrees with TextEncoder across the encoding widths', () => {
    for (const sample of ['', 'plain ascii', 'é', 'ünïcodé', '中文', '😀', 'a😀b中é']) {
      expect(utf8ByteLength(sample)).toBe(encoded(sample))
    }
  })

  it('counts a lone surrogate as its replacement, like TextEncoder does', () => {
    for (const sample of ['\ud83d', 'a\ude00b']) {
      expect(utf8ByteLength(sample)).toBe(encoded(sample))
    }
  })

  it('counts a surrogate pair once, not twice', () => {
    expect(utf8ByteLength('😀')).toBe(4)
    expect(utf8ByteLength('😀😀')).toBe(8)
  })
})

/** A listing reply of the shape the node cap would refuse: `rows` records of four fields each. */
function listingReply(rows: number): string {
  const records = Array.from({ length: rows }, (_, index) => ({
    id: index,
    name: `worktree-${index}`,
    branch: 'main',
    dirty: false
  }))
  return JSON.stringify({
    v: 1,
    type: 'reply',
    id: 'a'.repeat(22),
    payload: { ok: true, result: records }
  })
}

function parsed(raw: string, direction: 'page-to-shell' | 'shell-to-page' = 'page-to-shell') {
  const read = parseBridgeMessage(raw, direction)
  return read.ok ? { ok: true } : read
}

describe('parseBridgeMessage byte cap', () => {
  it('accepts a frame of exactly the cap', () => {
    const raw = jsonStringOfBytes(BRIDGE_MAX_MESSAGE_BYTES)
    expect(utf8ByteLength(raw)).toBe(BRIDGE_MAX_MESSAGE_BYTES)
    expect(parsed(raw)).toEqual(OK)
  })

  it('refuses a frame one byte over the cap', () => {
    expect(parsed(jsonStringOfBytes(BRIDGE_MAX_MESSAGE_BYTES + 1))).toEqual(OVERSIZED)
  })

  it('measures bytes, not code units, so multi-byte text cannot slip past', () => {
    const raw = `"${'é'.repeat(BRIDGE_MAX_MESSAGE_BYTES / 2)}"`
    expect(raw.length).toBeLessThan(BRIDGE_MAX_MESSAGE_BYTES)
    expect(parsed(raw)).toEqual(OVERSIZED)
  })
})

describe('parseBridgeMessage document caps', () => {
  const objectEntries = Array.from({ length: BRIDGE_MAX_NODES }, (_, index) => `"k${index}":0`)

  it.each([
    ['text that is not JSON', '{', MALFORMED],
    ['an empty string', '', MALFORMED],
    ['nesting of exactly the depth cap', nestedArrays(BRIDGE_MAX_DEPTH), OK],
    ['nesting one level past the depth cap', nestedArrays(BRIDGE_MAX_DEPTH + 1), TOO_DEEP],
    [
      'object nesting, the same as array nesting',
      `${'{"a":'.repeat(BRIDGE_MAX_DEPTH)}0${'}'.repeat(BRIDGE_MAX_DEPTH)}`,
      TOO_DEEP
    ],
    ['exactly the node cap', arrayOfNodes(BRIDGE_MAX_NODES), OK],
    ['one node past the cap', arrayOfNodes(BRIDGE_MAX_NODES + 1), TOO_MANY_NODES],
    ['object values counted as nodes too', `{${objectEntries.join(',')}}`, TOO_MANY_NODES]
  ])('judges %s', (_name, raw, expected) => {
    expect(parsed(raw)).toEqual(expected)
  })

  it('returns the parsed document when every cap holds', () => {
    expect(parseBridgeMessage('{"v":1,"type":"ready"}', 'page-to-shell')).toEqual({
      ok: true,
      message: { v: 1, type: 'ready' }
    })
  })
})

describe('the agreed numbers', () => {
  it('pins what a released shell and a served page believe about each other', () => {
    // wire, not tuning: the page bundle and the installed shell never negotiate these
    expect({
      messageBytes: BRIDGE_MAX_MESSAGE_BYTES,
      depth: BRIDGE_MAX_DEPTH,
      nodes: BRIDGE_MAX_NODES,
      methodChars: BRIDGE_MAX_METHOD_CHARS,
      pendingRequests: BRIDGE_MAX_PENDING_REQUESTS,
      subscriptions: BRIDGE_MAX_SUBSCRIPTIONS,
      replyBytes: BRIDGE_MAX_REPLY_BYTES,
      replyParts: BRIDGE_MAX_REPLY_PARTS
    }).toEqual({
      messageBytes: 655_360,
      depth: 16,
      nodes: 20_000,
      methodChars: 64,
      pendingRequests: 64,
      subscriptions: 32,
      replyBytes: 8_388_608,
      replyParts: 27
    })
  })
})

describe('derived caps', () => {
  it('allows enough parts for a ceiling-sized reply whose every byte re-escapes', () => {
    // A chunk is JSON text inside a JSON string, so re-escaping it at worst doubles it.
    const worstCaseFrames = Math.ceil((BRIDGE_MAX_REPLY_BYTES * 2) / BRIDGE_MAX_MESSAGE_BYTES)
    expect(BRIDGE_MAX_REPLY_PARTS).toBeGreaterThan(worstCaseFrames)
  })
})

describe('parseBridgeMessage direction', () => {
  it('lets a reply past the node cap through, and refuses the same document from the page', () => {
    const raw = listingReply(5_000)
    expect(utf8ByteLength(raw)).toBeLessThan(BRIDGE_MAX_MESSAGE_BYTES)
    expect(parsed(raw)).toEqual(TOO_MANY_NODES)
    expect(parsed(raw, 'shell-to-page')).toEqual(OK)
  })

  it.each([
    ['exactly the node count the design note called out', arrayOfNodes(25_000), TOO_MANY_NODES],
    ['nesting past the depth cap', nestedArrays(BRIDGE_MAX_DEPTH + 1), TOO_DEEP]
  ])('takes %s from the shell and refuses it from the page', (_name, raw, fromPage) => {
    expect(parsed(raw, 'shell-to-page')).toEqual(OK)
    expect(parsed(raw)).toEqual(fromPage)
  })

  it.each([
    ['a frame of exactly the byte cap', jsonStringOfBytes(BRIDGE_MAX_MESSAGE_BYTES), OK],
    ['one byte over it', jsonStringOfBytes(BRIDGE_MAX_MESSAGE_BYTES + 1), OVERSIZED],
    ['text that is not JSON', '{', MALFORMED]
  ])('holds a reply to the same rule for %s', (_name, raw, expected) => {
    expect(parsed(raw, 'shell-to-page')).toEqual(expected)
  })
})

// parsed rather than prefix-matched: `startsWith` reads a scheme out of `javascript:alert("https://x")`
describe('the URLs a page may hand to the shell', () => {
  it.each([
    'https://github.com/stablyai/orca/pull/1',
    'http://localhost:3000/x?y=1#z',
    'mailto:someone@example.com?subject=hi',
    'https://user:pass@example.com/a%20b'
  ])('takes %s', (url) => {
    expect(isBridgeExternalLinkUrl(url)).toBe(true)
  })

  it.each([
    'javascript:alert("https://example.com")',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>1</script>',
    'intent://scan/#Intent;scheme=zxing;end',
    'quirky-mobile-web://session/x',
    'ftp://example.com/f',
    '',
    '/h/host-a/tasks',
    '//example.com',
    'example.com',
    'https://'
  ])('refuses %j, another scheme or no absolute URL at all', (url) => {
    expect(isBridgeExternalLinkUrl(url)).toBe(false)
    expect(readBridgeExternalLinkUrl(url)).toBeNull()
  })

  it('holds the URL to the same cap a route href gets', () => {
    const under = `https://example.com/${'a'.repeat(BRIDGE_MAX_EXTERNAL_LINK_CHARS - 20)}`
    expect(under).toHaveLength(BRIDGE_MAX_EXTERNAL_LINK_CHARS)
    expect(isBridgeExternalLinkUrl(under)).toBe(true)
    expect(isBridgeExternalLinkUrl(`${under}a`)).toBe(false)
  })
})

// the WHATWG parser strips tab, LF, CR and outer space, so the parsed href is what has to cross
describe('the URL that actually crosses', () => {
  it.each([
    ['ht\ntps://example.com', 'https://example.com/'],
    ['https://example.com/a\r\n', 'https://example.com/a'],
    ['  https://example.com/a  ', 'https://example.com/a'],
    ['https:example.com', 'https://example.com/'],
    ['https://example.com', 'https://example.com/']
  ])('reads %j as its parsed href', (raw, href) => {
    expect(readBridgeExternalLinkUrl(raw)).toBe(href)
  })

  it('holds the normalized form to the cap, not just the string it was handed', () => {
    const raw = `https://example.com/${'\u00e9'.repeat(BRIDGE_MAX_EXTERNAL_LINK_CHARS - 21)}`
    expect(raw.length).toBeLessThanOrEqual(BRIDGE_MAX_EXTERNAL_LINK_CHARS)
    expect(new URL(raw).href.length).toBeGreaterThan(BRIDGE_MAX_EXTERNAL_LINK_CHARS)
    expect(readBridgeExternalLinkUrl(raw)).toBeNull()
  })
})
