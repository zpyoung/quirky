import { describe, expect, it } from 'vitest'
import {
  BrowserScreencastOpcode,
  type BrowserScreencastFrame
} from '../../transport/browser-screencast-protocol'
import { isRpcResponse } from '../../transport/rpc-response-shape'
import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_METHOD_CHARS,
  BRIDGE_MAX_REPLY_PARTS,
  BRIDGE_MAX_ROUTE_PARAM_CHARS,
  BRIDGE_MAX_ROUTE_PARAMS,
  BRIDGE_MAX_ROUTE_PATHNAME_CHARS,
  BRIDGE_MAX_VIEWPORT_COLS,
  BRIDGE_MAX_VIEWPORT_ROWS,
  BRIDGE_ROUTE_HREF_PATTERN,
  BRIDGE_ROUTE_PATHNAME_PATTERN
} from './bridge-caps'
import { BRIDGE_HAPTICS_KINDS, BRIDGE_HAPTICS_NOTIFY } from './bridge-haptics-notify'
import {
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY,
  BRIDGE_PROTOCOL_VERSION,
  readBridgeClientMessage,
  readBridgeHostMessage,
  type BridgeHostMessage
} from './bridge-envelope'
import { BRIDGE_BACK_CLAIM_NOTIFY } from './bridge-page-back'
import { BRIDGE_PAGE_PAINTED } from './bridge-page-painted'

const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const CONNECTION = {
  state: 'connected',
  reconnectAttempt: 0,
  lastConnectedAt: 1_700_000_000_000,
  lastInboundAt: null,
  generation: 2
}
const GRANTS = { rpc: { maxPendingRequests: 64, maxSubscriptions: 32 }, native: [] }
const SUCCESS_PAYLOAD = {
  id: 'r1',
  ok: true,
  result: { worktrees: [] },
  _meta: { runtimeId: 'runtime-a' }
}

const BINARY_FRAME = {
  b64: 'AAAA',
  format: 'jpeg',
  frameSeq: 7,
  metadata: { imageWidth: 390, imageHeight: 844, timestamp: 1_700_000_000.5 }
}

type BridgeBinaryEvent = Extract<BridgeHostMessage, { binary: unknown }>

function asDecodedFrameFields(
  binary: BridgeBinaryEvent['binary']
): Omit<BrowserScreencastFrame, 'image'> {
  return {
    opcode: BrowserScreencastOpcode.Frame,
    seq: binary.frameSeq,
    format: binary.format,
    metadata: binary.metadata
  }
}

function readClient(message: unknown): ReturnType<typeof readBridgeClientMessage> {
  return readBridgeClientMessage(JSON.stringify(message))
}

function readHost(message: unknown): ReturnType<typeof readBridgeHostMessage> {
  return readBridgeHostMessage(JSON.stringify(message))
}

function client(fields: Record<string, unknown>): Record<string, unknown> {
  return { v: BRIDGE_PROTOCOL_VERSION, ...fields }
}

const notify = (name: string, fields: Record<string, unknown> = {}) => ({
  type: 'notify',
  name,
  ...fields
})
const viewport = (cols: number, rows: number) =>
  notify('terminalViewport', { terminal: 't1', cols, rows })
const request = (fields: Record<string, unknown> = {}) => ({
  type: 'request',
  id: ID,
  method: 'status.get',
  ...fields
})
const binaryEvent = (binary: unknown) => ({ type: 'event', id: ID, seq: 1, binary })
const init = (fields: Record<string, unknown> = {}) => ({
  type: 'init',
  sessionId: 's1',
  buildId: 'b1',
  connection: CONNECTION,
  grants: GRANTS,
  ...fields
})
const failure = (error: Record<string, unknown>) => ({ type: 'error', id: ID, error })
const reply = (fields: Record<string, unknown>) => ({ type: 'reply', id: ID, ...fields })
const end = (reason: string) => ({ type: 'end', id: ID, reason })
const cancel = (target: string, id = ID) => ({ type: 'cancel', id, target })
const ack = (seq: number) => ({ type: 'ack', id: ID, seq })
const subscribe = (method: string, fields: Record<string, unknown>) => ({
  type: 'subscribe',
  id: ID,
  method,
  ...fields
})

describe('client messages', () => {
  it.each<[string, Record<string, unknown>]>([
    ['ready', { type: 'ready' }],
    ['a page painted notify', notify(BRIDGE_PAGE_PAINTED)],
    ['a back claim', notify(BRIDGE_BACK_CLAIM_NOTIFY, { claimed: true })],
    ['a back claim being let go', notify(BRIDGE_BACK_CLAIM_NOTIFY, { claimed: false })],
    ['request without params', request()],
    ['request with params', request({ params: { a: 1 } })],
    [
      'request with options',
      request({
        options: { timeoutMs: 5000, budgetSpansConnect: true, failWhenDisconnected: false }
      })
    ],
    ['subscribe', subscribe('terminal.subscribe', { params: { t: 'x' } })],
    [
      'subscribe wanting binary',
      subscribe('browser.screencast', { params: {}, wantsBinary: true })
    ],
    ['cancel of a request', cancel('request')],
    ['cancel of a subscription', cancel('subscription')],
    ['ack', ack(0)],
    ['foreground notify', notify('foreground')],
    ['foreground notify with a reason', notify('foreground', { reason: 'focus' })],
    ['terminal viewport notify', viewport(80, 24)],
    [
      'a terminal viewport notify of exactly the bounds',
      viewport(BRIDGE_MAX_VIEWPORT_COLS, BRIDGE_MAX_VIEWPORT_ROWS)
    ],
    [
      'a page fault notify',
      notify(BRIDGE_FAULT_GRANT, {
        error: { category: 'Error', message: 'the route threw', isRpcDeliveryUnknown: false }
      })
    ],
    ['a navigate-back notify', notify(BRIDGE_NAVIGATE_BACK_NOTIFY)],
    // spread from the list, so a kind missing from the schema's enum fails here
    ...BRIDGE_HAPTICS_KINDS.map(
      (kind) =>
        [`a ${kind} haptics notify`, notify(BRIDGE_HAPTICS_NOTIFY, { kind })] satisfies [
          string,
          Record<string, unknown>
        ]
    ),
    ['a method of exactly the cap', request({ method: 'm'.repeat(BRIDGE_MAX_METHOD_CHARS) })],
    ['close', { type: 'close' }]
  ])('accepts %s', (_name, fields) => {
    expect(readClient(client(fields)).ok).toBe(true)
  })

  it('drops a target a page attached to a navigate-back, rather than carrying it to the shell', () => {
    const read = readClient(client(notify(BRIDGE_NAVIGATE_BACK_NOTIFY, { href: '/h/host-a' })))
    expect(read).toEqual({
      ok: true,
      message: {
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: BRIDGE_NAVIGATE_BACK_NOTIFY
      }
    })
  })

  it.each([
    ['a version this shell does not speak', { ...client({ type: 'ready' }), v: 2 }],
    ['a missing version', { type: 'ready' }],
    ['an unknown type', client({ type: 'hello' })],
    ['an id of the wrong length', client(cancel('request', 'short'))],
    ['a method over the cap', client(request({ method: 'm'.repeat(BRIDGE_MAX_METHOD_CHARS + 1) }))],
    ['an empty method', client(request({ method: '' }))],
    ['an unknown cancel target', client(cancel('stream'))],
    ['a negative ack sequence', client(ack(-1))],
    ['a fractional ack sequence', client(ack(1.5))],
    ['an unknown notify name', client(notify('battery'))],
    ['an unknown foreground reason', client(notify('foreground', { reason: 'tap' }))],
    ['a viewport of zero columns', client(viewport(0, 24))],
    ['a viewport one column over the bound', client(viewport(BRIDGE_MAX_VIEWPORT_COLS + 1, 24))],
    ['a viewport one row over the bound', client(viewport(80, BRIDGE_MAX_VIEWPORT_ROWS + 1))],
    ['a page fault carrying no error', client(notify(BRIDGE_FAULT_GRANT))],
    [
      'a page fault whose error is not a capture',
      client(notify(BRIDGE_FAULT_GRANT, { error: 'the route threw' }))
    ],
    [
      'a haptic this app has no function for',
      client(notify(BRIDGE_HAPTICS_NOTIFY, { kind: 'heavyImpact' }))
    ],
    ['a haptics notify naming no kind', client(notify(BRIDGE_HAPTICS_NOTIFY))],
    ['a bare array', []],
    ['a bare string', 'ready']
  ])('refuses %s', (_name, message) => {
    expect(readClient(message)).toEqual({ ok: false, refusal: 'unrecognised-message' })
  })

  it('keeps an absent params absent, so the host replays the arity the page used', () => {
    const read = readClient(client({ type: 'request', id: ID, method: 'status.get' }))
    expect(read.ok && read.message.type === 'request' && 'params' in read.message).toBe(false)
  })

  it('keeps an explicit null params, which is not the same call', () => {
    const read = readClient(client({ type: 'request', id: ID, method: 'status.get', params: null }))
    expect(read.ok && read.message.type === 'request' && read.message.params).toBeNull()
  })

  it('drops a field it does not know rather than refusing the frame', () => {
    const read = readClient(client({ type: 'ready', sentAt: 5 }))
    expect(read).toEqual({ ok: true, message: { v: BRIDGE_PROTOCOL_VERSION, type: 'ready' } })
  })

  it('carries the frame refusal through rather than relabelling it', () => {
    expect(readBridgeClientMessage('{')).toEqual({ ok: false, refusal: 'malformed-json' })
  })
})

describe('host messages', () => {
  /** An otherwise valid `init`, so a refusal below is the route's and not the frame's. */
  const initRoute = (route: unknown) => client(init({ route }))
  const route = (pathname: string, params?: unknown) =>
    initRoute(params === undefined ? { pathname } : { pathname, params })

  it.each([
    ['init', init()],
    [
      'an init naming the screen the page should open',
      init({ route: { pathname: '/h/host-a/session/wt-1', params: { name: 'a branch' } } })
    ],
    [
      'an init whose segments merely contain dots, which are names and not navigation',
      init({ route: { pathname: '/h/a..b/...' } })
    ],
    [
      'an init whose segments merely carry percent escapes, which are text and not navigation',
      init({ route: { pathname: '/h/a%20b/%2ex/a%2fb' } })
    ],
    ['state', { type: 'state', connection: CONNECTION }],
    ['a back press handed to the page', { type: 'back' }],
    ['a whole reply', reply({ payload: SUCCESS_PAYLOAD })],
    [
      'a failure reply, which is data and not a rejection',
      reply({
        payload: {
          id: 'r1',
          ok: false,
          error: { code: 'forbidden', message: 'no', data: { scope: 'mobile' } },
          _meta: { runtimeId: 'runtime-a' }
        }
      })
    ],
    ['a reply part', reply({ part: { i: 0, of: 2 }, chunk: '{"id"' })],
    [
      'a part index of exactly one below the part cap',
      reply({ part: { i: BRIDGE_MAX_REPLY_PARTS - 1, of: BRIDGE_MAX_REPLY_PARTS }, chunk: 'x' })
    ],
    ['an event', { type: 'event', id: ID, seq: 0, payload: { type: 'data' } }],
    ['a binary event', binaryEvent(BINARY_FRAME)],
    ['an unsubscribed end', end('unsubscribed')],
    ['a closed end', end('closed')],
    ['an overflow end', end('overflow')],
    ['an error', failure({ category: 'Error', message: 'x', isRpcDeliveryUnknown: true })],
    [
      'an error whose code is an object',
      failure({ category: 'Error', message: 'x', isRpcDeliveryUnknown: false, code: { n: 1 } })
    ]
  ])('accepts %s', (_name, fields) => {
    expect(readHost(client(fields)).ok).toBe(true)
  })

  it("keeps the host's stored name identity, which the page's title rule reads", () => {
    const host = {
      id: 'host-a',
      name: 'm4airs-Air',
      lastKnownMachineName: 'm4airs-Air',
      lastKnownHostPlatform: 'darwin',
      endpoint: 'ws://host-a',
      lastConnected: 0
    }
    const read = readHost(client(init({ host })))
    expect(read.ok && read.message.type === 'init' ? read.message.host : null).toEqual(host)
  })

  it('drops a name-identity value this page cannot read instead of refusing the init', () => {
    const read = readHost(
      client(
        init({
          host: {
            id: 'host-a',
            name: 'Studio',
            personalName: '',
            lastKnownMachineName: 'Studio',
            lastKnownHostPlatform: 'plan9',
            endpoint: 'ws://host-a',
            lastConnected: 0
          }
        })
      )
    )
    const host = read.ok && read.message.type === 'init' ? read.message.host : null
    expect(host).toMatchObject({ id: 'host-a', name: 'Studio', lastKnownMachineName: 'Studio' })
    expect(host?.personalName).toBeUndefined()
    expect(host?.lastKnownHostPlatform).toBeUndefined()
  })

  it.each([
    ['an init without a build id', client(init({ buildId: '' }))],
    [
      'a connection state the transport does not have',
      client({ type: 'state', connection: { ...CONNECTION, state: 'idle' } })
    ],
    [
      'a connection snapshot missing its generation',
      client({
        type: 'state',
        connection: {
          state: 'connected',
          reconnectAttempt: 0,
          lastConnectedAt: null,
          lastInboundAt: null
        }
      })
    ],
    ['a reply whose payload is not an envelope', client(reply({ payload: { ok: true } }))],
    [
      'a part index past the part cap',
      client(reply({ part: { i: BRIDGE_MAX_REPLY_PARTS, of: BRIDGE_MAX_REPLY_PARTS }, chunk: 'x' }))
    ],
    ['a part count of zero', client(reply({ part: { i: 0, of: 0 }, chunk: 'x' }))],
    ['a binary event carrying only its bytes', client(binaryEvent({ b64: 'AAAA' }))],
    [
      'a binary event without the screencast frame seq',
      client(binaryEvent({ b64: 'AAAA', format: 'jpeg', metadata: {} }))
    ],
    [
      'a binary event in a format the screencast cannot produce',
      client(binaryEvent({ ...BINARY_FRAME, format: 'webp' }))
    ],
    [
      'a binary event whose metadata is not an object',
      client(binaryEvent({ ...BINARY_FRAME, metadata: 7 }))
    ],
    ['an end for a reason that is not one of the three', client(end('done'))],
    // these reach `history.replaceState`, which normalises or throws on them
    ['an init route that is not rooted', route('h/host-a')],
    ['an init route that is protocol-relative', route('//evil.example/h')],
    ['an init route that is backslash-relative', route('/\\evil.example/h')],
    ['an init route carrying its own query', route('/h/a?name=b')],
    ['an init route carrying a fragment', route('/h/a#top')],
    ['an init route that climbs out of its prefix', route('/../../etc')],
    ['an init route with an interior dot segment', route('/h/a/../render-check-host')],
    ['an init route ending in a dot segment', route('/h/a/..')],
    ['an init route with a single dot segment', route('/h/./a')],
    ['an init route with an interior backslash', route('/h/a\\b')],
    // a URL parser percent-decodes before it resolves, so these climb exactly as `..` does
    ['an init route that climbs out of its prefix percent-encoded', route('/h/%2e%2e/x')],
    ['an init route that climbs out of its prefix in capitals', route('/h/%2E%2E/x')],
    ['an init route with a half-encoded dot segment', route('/h/.%2e/a')],
    ['an init route with a single encoded dot segment', route('/h/%2e/a')],
    ['an init route with an empty interior segment', route('/h//a')],
    ['an init route with an empty pathname', route('')],
    [
      'an init route over the pathname cap',
      route(`/${'h'.repeat(BRIDGE_MAX_ROUTE_PATHNAME_CHARS)}`)
    ],
    [
      'an init route with more params than the cap',
      route(
        '/h/a',
        Object.fromEntries(
          Array.from({ length: BRIDGE_MAX_ROUTE_PARAMS + 1 }, (_value, index) => [
            `k${String(index)}`,
            'v'
          ])
        )
      )
    ],
    [
      'an init route with a param value over the cap',
      route('/h/a', { name: 'v'.repeat(BRIDGE_MAX_ROUTE_PARAM_CHARS + 1) })
    ],
    ['an init route whose param is not a string', route('/h/a', { n: 1 })]
  ])('refuses %s', (_name, message) => {
    expect(readHost(message)).toEqual({ ok: false, refusal: 'unrecognised-message' })
  })

  it('passes a reply payload through verbatim, including fields it does not know', () => {
    const payload = {
      ...SUCCESS_PAYLOAD,
      streaming: true,
      _meta: { runtimeId: 'runtime-a', hostVersion: '9.9.9' },
      hint: 'from a newer host'
    }
    const read = readHost(client(reply({ payload })))
    expect(
      read.ok && read.message.type === 'reply' && 'payload' in read.message && read.message.payload
    ).toEqual(payload)
  })
})

describe('the reply reader is the native acceptance predicate', () => {
  // parity with the native client's reader, which the page stands in for
  it.each([
    ['a success the runtime stamped', { id: 'r1', ok: true, result: 1, _meta: { runtimeId: 'a' } }],
    ['a success with no `_meta` at all', { id: 'r1', ok: true, result: 1 }],
    ['a success whose result is null', { id: 'r1', ok: true, result: null }],
    ['a streaming success with no `_meta`', { id: 'r1', ok: true, result: 1, streaming: true }],
    ['a failure with no `_meta`', { id: 'r1', ok: false, error: { code: 'x', message: 'y' } }],
    [
      'a failure whose runtime id is null, which the shared envelope allows',
      { id: 'r1', ok: false, error: { code: 'x', message: 'y' }, _meta: { runtimeId: null } }
    ],
    ['`ok` with no result key', { id: 'r1', ok: true }],
    ['a failure carrying no error', { id: 'r1', ok: false }],
    [
      'a failure whose error code is a number',
      { id: 'r1', ok: false, error: { code: 1, message: 'y' } }
    ],
    ['a reply with no id', { ok: true, result: 1 }],
    ['a reply whose id is a number', { id: 1, ok: true, result: 1 }]
  ])('agrees with the native predicate on %s', (_name, payload) => {
    expect(readHost(client(reply({ payload }))).ok).toBe(isRpcResponse(payload))
  })

  it('hands a reply with no `_meta` back verbatim', () => {
    const payload = { id: 'r1', ok: true, result: { rows: 2 }, hint: 'from a newer host' }
    const read = readHost(client(reply({ payload })))
    expect(
      read.ok && read.message.type === 'reply' && 'payload' in read.message && read.message.payload
    ).toEqual(payload)
  })
})

describe('the screencast frame reader', () => {
  it('refuses a screencast metadata field that is not a finite number', () => {
    const keys = [
      'offsetTop',
      'pageScaleFactor',
      'deviceWidth',
      'deviceHeight',
      'imageWidth',
      'imageHeight',
      'scrollOffsetX',
      'scrollOffsetY',
      'timestamp'
    ]
    for (const key of keys) {
      const binary = { ...BINARY_FRAME, metadata: { [key]: '390' } }
      expect([key, readHost(client(binaryEvent(binary))).ok]).toEqual([key, false])
    }
  })

  it('carries a decoded screencast frame whole, minus its bytes', () => {
    const read = readHost(client(binaryEvent(BINARY_FRAME)))
    const binary =
      read.ok && read.message.type === 'event' && 'binary' in read.message
        ? read.message.binary
        : null
    expect(binary).toEqual(BINARY_FRAME)
    expect(binary === null ? null : asDecodedFrameFields(binary)).toEqual({
      opcode: BrowserScreencastOpcode.Frame,
      seq: BINARY_FRAME.frameSeq,
      format: BINARY_FRAME.format,
      metadata: BINARY_FRAME.metadata
    })
  })
})

describe('the readers bound their two directions differently', () => {
  const records = Array.from({ length: 5_000 }, (_, index) => ({
    id: index,
    name: `worktree-${index}`,
    branch: 'main',
    dirty: false
  }))

  it('accepts a reply carrying more values than the page-to-shell node cap', () => {
    const read = readHost({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'reply',
      id: ID,
      payload: { ...SUCCESS_PAYLOAD, result: records }
    })
    expect(
      read.ok && read.message.type === 'reply' && 'payload' in read.message && read.message.payload
    ).toEqual({
      ...SUCCESS_PAYLOAD,
      result: records
    })
  })

  it('refuses the page sending that many values back the other way', () => {
    expect(
      readClient(client({ type: 'request', id: ID, method: 'worktree.list', params: { records } }))
    ).toEqual({ ok: false, refusal: 'too-many-nodes' })
  })

  it('still refuses a host frame one byte over the frame cap', () => {
    const padding = 'x'.repeat(BRIDGE_MAX_MESSAGE_BYTES)
    const raw = JSON.stringify({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'reply',
      id: ID,
      payload: { ...SUCCESS_PAYLOAD, result: padding }
    })
    expect(raw.length).toBeGreaterThan(BRIDGE_MAX_MESSAGE_BYTES)
    expect(readBridgeHostMessage(raw)).toEqual({ ok: false, refusal: 'oversized' })
  })
})

describe('the segment rule both route patterns are built from', () => {
  it('refuses a dot segment in either position, however it is spelled', () => {
    for (const spelling of ['/h/../a', '/h/%2e%2e/a', '/h/%2E%2E/a', '/h/.%2e/a', '/h/%2e/a']) {
      expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test(spelling), spelling).toBe(false)
      expect(BRIDGE_ROUTE_HREF_PATTERN.test(spelling), spelling).toBe(false)
    }
  })

  it('refuses a trailing dot segment the query is what ends, not a slash', () => {
    for (const spelling of ['/h/..?x', '/h/%2e%2e?x', '/h/.?x', '/h/a/..?x', '/h/..?']) {
      expect(BRIDGE_ROUTE_HREF_PATTERN.test(spelling), spelling).toBe(false)
    }
  })

  it('takes an escape that is part of a name, in either position', () => {
    expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test('/h/a%20b/%2ex/a%2fb')).toBe(true)
    expect(BRIDGE_ROUTE_HREF_PATTERN.test('/h/a%20b/%2ex?from=list')).toBe(true)
  })
})
