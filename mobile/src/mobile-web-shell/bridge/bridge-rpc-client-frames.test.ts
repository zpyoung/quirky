import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserScreencastOpcode } from '../../transport/browser-screencast-protocol'
import { isRpcDeliveryUnknown } from '../../transport/rpc-delivery-ambiguity'
import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_PENDING_REQUESTS,
  BRIDGE_MAX_SUBSCRIPTIONS
} from './bridge-caps'
import { BRIDGE_MAX_UNACKED_BYTES, BRIDGE_MAX_UNACKED_FRAMES } from '../bridge-host-subscriptions'
import {
  BRIDGE_ACK_INTERVAL_BYTES,
  BRIDGE_ACK_INTERVAL_FRAMES,
  BridgeClientSubscriptions
} from './bridge-client-subscriptions'
import { BRIDGE_PROTOCOL_VERSION, type BridgeHostMessage } from './bridge-envelope'
import {
  BRIDGE_READY_RETRY_MAX_MS,
  BRIDGE_READY_RETRY_MIN_MS
} from './bridge-client-init-handshake'
import {
  BridgeClientCapExceededError,
  BridgeClientClosedError,
  BridgeClientNotReadyError
} from './bridge-rpc-client'
import {
  CONNECTION,
  INIT,
  createPageClient,
  eventFrame,
  idOf,
  readError
} from './bridge-page-client-test-harness'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

type Page = ReturnType<typeof createPageClient>
type PageOptions = Parameters<typeof createPageClient>[0]

const V = BRIDGE_PROTOCOL_VERSION
const GONE = { category: 'Error', message: 'gone', isRpcDeliveryUnknown: false }
const STREAM_ERROR = { type: 'error', message: expect.any(String) }

function startedPage(options?: PageOptions): Page {
  const page = createPageClient(options)
  page.start()
  return page
}

function requested(options?: PageOptions) {
  const page = startedPage(options)
  const answer = page.client.sendRequest('worktree.ps')
  return { page, answer, id: idOf(page, 0) }
}

function subscribed(onData: (payload: unknown) => void = vi.fn(), options?: PageOptions) {
  const page = startedPage(options)
  const dispose = page.client.subscribe('terminal.stream', {}, onData)
  return { page, dispose, id: idOf(page, 0) }
}

function sentOfType(page: Page, type: string) {
  return page.frames().filter((frame) => frame.type === type)
}

function deliverReply(page: Page, id: string, result: unknown): void {
  const payload = { id, ok: true, result, _meta: { runtimeId: 'runtime-a' } }
  page.deliver({ v: V, type: 'reply', id, payload })
}

function deliverPart(page: Page, id: string, i: number, chunk: string): void {
  page.deliver({ v: V, type: 'reply', id, part: { i, of: 2 }, chunk })
}

function deliverError(page: Page, id: string, error: unknown = GONE): void {
  page.deliver({ v: V, type: 'error', id, error })
}

function deliverEnd(page: Page, id: string, reason: 'closed' | 'overflow'): void {
  page.deliver({ v: V, type: 'end', id, reason })
}

function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((thrown: unknown) => thrown)
}

/** Delivers a reply for `id` in two parts and reads that the page assembled it. */
async function expectAssembles(page: Page, id: string, answer: Promise<unknown>): Promise<void> {
  const payload = { id, ok: true, result: 'assembled', _meta: { runtimeId: 'runtime-a' } }
  const serialized = JSON.stringify(payload)
  const cut = Math.floor(serialized.length / 2)
  deliverPart(page, id, 0, serialized.slice(0, cut))
  deliverPart(page, id, 1, serialized.slice(cut))
  await expect(answer).resolves.toEqual(payload)
}

function times(count: number, run: (index: number) => void): void {
  for (let index = 0; index < count; index += 1) {
    run(index)
  }
}

describe('bridge client handshake', () => {
  it('advertises foreground exit support in its session request', () => {
    const page = createPageClient()
    expect(page.frames()).toEqual([
      { v: BRIDGE_PROTOCOL_VERSION, type: 'ready', appInactiveFrames: true }
    ])
  })

  it('keeps asking on a widening backoff until init answers', () => {
    const page = createPageClient()
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MIN_MS)
    expect(page.sent).toHaveLength(2)
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MIN_MS)
    expect(page.sent).toHaveLength(2)
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MIN_MS)
    expect(page.sent).toHaveLength(3)
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MAX_MS * 4)
    expect(page.sent.length).toBeGreaterThan(3)
  })

  it('asks no less often than the ceiling, however long the shell stays quiet', () => {
    const page = createPageClient()
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MAX_MS * 4)
    const asked = page.sent.length
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MAX_MS)
    expect(page.sent).toHaveLength(asked + 1)
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MAX_MS * 10)
    expect(page.sent).toHaveLength(asked + 11)
  })

  it('stops asking once init lands', () => {
    const page = createPageClient()
    page.start()
    vi.advanceTimersByTime(BRIDGE_READY_RETRY_MAX_MS * 10)
    expect(page.sent).toHaveLength(1)
  })

  it('keeps what it holds when the same shell answers a second time', async () => {
    const page = startedPage()
    const onData = vi.fn()
    const answer = page.client.sendRequest('worktree.ps')
    page.client.subscribe('terminal.stream', {}, onData)
    page.deliver(INIT)
    page.deliver(eventFrame(idOf(page, 1), 1, 'still live'))
    expect(onData.mock.calls).toEqual([['still live']])
    deliverReply(page, idOf(page, 0), 'ok')
    await expect(answer).resolves.toMatchObject({ ok: true })
  })

  // a rebuilt host under the same page has empty tables and would never answer what the page holds
  it('settles everything the shell it lost was holding before adopting the new one', async () => {
    const page = startedPage()
    const onData = vi.fn()
    const answer = page.client.sendRequest('worktree.ps')
    page.client.subscribe('terminal.stream', {}, onData)
    page.deliver({ ...INIT, sessionId: 'session-b' })
    const error = await rejection(answer)
    expect(readError(error).name).toBe('BridgeShellReplacedError')
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    expect(onData.mock.calls).toEqual([[STREAM_ERROR]])
    expect(page.client.getShellSession()?.sessionId).toBe('session-b')
  })

  it('reads the connection snapshot init primed it with', () => {
    const page = createPageClient()
    page.start()
    expect(page.client.getState()).toBe('connected')
    expect(page.client.getReconnectAttempt()).toBe(2)
    expect(page.client.getLastConnectedAt()).toBe(1700)
    expect(page.client.getLastInboundAt?.()).toBe(1800)
    expect(page.client.getGeneration?.()).toBe(5)
    expect(page.client.getShellSession()).toEqual({
      sessionId: 'session-a',
      buildId: 'build-a',
      grants: INIT.grants,
      // what a shell too old to name a screen, page routes or insets reads as
      route: null,
      pageRoutes: [],
      pageRouteGrants: null,
      safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      keyboardInset: 0,
      colorScheme: 'dark',
      host: null,
      storage: {},
      storageOversize: [],
      ownsHostArea: false
    })
  })

  it("opens for a newer app's keys, which the page need not know", () => {
    const page = createPageClient()
    page.deliver({ ...INIT, laterStorage: { 'quirky:autoCardLayout': 'true', 'quirky:new': 'x' } })
    expect(page.client.getShellSession()?.laterStorage).toEqual({
      'quirky:autoCardLayout': 'true',
      'quirky:new': 'x'
    })
  })

  it('carries the screen the shell opened this page for', () => {
    const page = createPageClient()
    const route = { pathname: '/h/host-a/session/wt-1', params: { name: 'a branch' } }
    page.deliver({ ...INIT, route })
    expect(page.client.getShellSession()?.route).toEqual(route)
  })

  it('answers a generation the shell does not keep with a constant epoch', () => {
    const page = createPageClient()
    page.deliver({ ...INIT, connection: { ...CONNECTION, generation: null } })
    expect(page.client.getGeneration?.()).toBe(0)
  })

  it('tells a waiting listener once, and a late one immediately', () => {
    const page = createPageClient()
    const early = vi.fn()
    const dropped = vi.fn()
    const release = page.client.onReady(dropped)
    page.client.onReady(early)
    release()
    page.start()
    expect(early).toHaveBeenCalledTimes(1)
    expect(dropped).not.toHaveBeenCalled()
    const late = vi.fn()
    page.client.onReady(late)
    expect(late).toHaveBeenCalledTimes(1)
    page.deliver(INIT)
    expect(early).toHaveBeenCalledTimes(1)
  })
})

describe('bridge client before a session', () => {
  it('refuses every member that would have to answer for one', () => {
    const { client, sent } = createPageClient()
    for (const member of [
      () => client.getState(),
      () => client.getReconnectAttempt(),
      () => client.getLastConnectedAt(),
      () => client.getLastInboundAt?.(),
      () => client.getGeneration?.(),
      () => client.sendRequest('worktree.ps'),
      () => client.subscribe('terminal.stream', {}, vi.fn()),
      () => client.notifyForeground(),
      () => client.updateTerminalSubscriptionViewport('t', { cols: 80, rows: 24 })
    ]) {
      expect(member, member.toString()).toThrow(BridgeClientNotReadyError)
    }
    expect(sent).toHaveLength(1)
  })

  it('still registers a state listener and still closes', () => {
    const page = createPageClient()
    expect(() => page.client.onStateChange(vi.fn())()).not.toThrow()
    expect(() => page.client.close()).not.toThrow()
  })

  it('drops a state frame that beat init rather than priming from it', () => {
    const page = createPageClient()
    page.deliver({ v: V, type: 'state', connection: { ...CONNECTION, state: 'reconnecting' } })
    expect(() => page.client.getState()).toThrow(BridgeClientNotReadyError)
    expect(page.diagnostics).toEqual([])
  })
})

describe('a listener of the page that throws on a frame it received', () => {
  it('is reported once, leaves the client usable, and never escapes the delivery', () => {
    const page = startedPage()
    const thrown = new Error('the pane hook could not apply it')
    page.client.onRouteUpdate(() => {
      throw thrown
    })
    const moved = {
      ...INIT,
      route: { pathname: '/h/host-a/session/wt-1', params: { paneKey: 'pane-1' } }
    }
    expect(() => page.deliver(moved)).not.toThrow()
    expect(page.diagnostics).toEqual([{ kind: 'inbound-listener-threw', error: thrown }])
    page.deliver(eventFrame('unknown-exchange-id-0', 1, 'x'))
    expect(page.diagnostics.map((entry) => entry.kind)).toEqual([
      'inbound-listener-threw',
      'refused'
    ])
  })
})

describe('bridge client after close', () => {
  it('goes inert instead of throwing into a teardown, and posts nothing more', async () => {
    const page = startedPage()
    page.client.close()
    expect(page.frames().at(-1)).toEqual({ v: V, type: 'close' })
    await expect(page.client.sendRequest('worktree.ps')).rejects.toThrow(BridgeClientClosedError)
    expect(() => page.client.subscribe('terminal.stream', {}, vi.fn())()).not.toThrow()
    expect(() => page.client.notifyForeground()).not.toThrow()
    expect(() =>
      page.client.updateTerminalSubscriptionViewport('t', { cols: 80, rows: 24 })
    ).not.toThrow()
    page.client.close()
    page.deliver(INIT)
    expect(page.sent).toHaveLength(2)
  })

  it('publishes disconnected and keeps answering the snapshot it last held', () => {
    const page = startedPage()
    const listener = vi.fn()
    page.client.onStateChange(listener)
    page.client.close()
    expect(listener).toHaveBeenCalledWith('disconnected')
    expect(page.client.getState()).toBe('disconnected')
    expect(page.client.getReconnectAttempt()).toBe(CONNECTION.reconnectAttempt)
    expect(page.client.getLastConnectedAt()).toBe(CONNECTION.lastConnectedAt)
    expect(page.client.getLastInboundAt?.()).toBe(CONNECTION.lastInboundAt)
    expect(page.client.getGeneration?.()).toBe(CONNECTION.generation)
  })

  it('answers nothing it never heard: a close before init leaves the getters unready', () => {
    const page = createPageClient()
    const listener = vi.fn()
    page.client.onStateChange(listener)
    page.client.close()
    expect(listener).not.toHaveBeenCalled()
    expect(() => page.client.getState()).toThrow(BridgeClientNotReadyError)
  })

  it('reads nothing more, even from a port that kept delivering', () => {
    const { page, id } = subscribed(vi.fn(), { keepDeliveringAfterUnsubscribe: true })
    page.client.close()
    page.deliver(INIT)
    page.deliver(eventFrame(id, 1, 'late'))
    page.deliverRaw('{ not json')
    expect(page.diagnostics).toEqual([])
    expect(page.client.getState()).toBe('disconnected')
  })

  it('says goodbye once, without a cancel for each stream it owned', () => {
    const { page } = subscribed()
    page.client.subscribe('terminal.stream', {}, vi.fn())
    page.client.close()
    expect(sentOfType(page, 'cancel')).toEqual([])
    expect(sentOfType(page, 'close')).toHaveLength(1)
  })
})

describe('bridge client replies', () => {
  it('rejects a reply the assembler refuses', async () => {
    const { page, answer, id } = requested()
    deliverPart(page, id, 0, '{')
    deliverPart(page, id, 0, '{')
    await expect(answer).rejects.toThrow('duplicate-part')
  })

  it('drops a reply or an error for an id it never opened, and says so', () => {
    const page = startedPage()
    const stranger = 'z'.repeat(22)
    deliverReply(page, stranger, 1)
    deliverError(page, stranger)
    expect(page.diagnostics).toEqual([{ kind: 'unknown-id' }, { kind: 'unknown-id' }])
  })

  it('frees the assembler slot of every id nobody is waiting on', async () => {
    const { page, answer, id } = requested()
    times(BRIDGE_MAX_PENDING_REQUESTS * 2, (index) =>
      deliverPart(page, index.toString(36).padStart(22, 'z'), 0, '{"a":')
    )
    await expectAssembles(page, id, answer)
  })

  it('gives back the assembler slot of every id it settles', async () => {
    const page = startedPage()
    const settled: Promise<unknown>[] = []
    times(BRIDGE_MAX_PENDING_REQUESTS, (index) => {
      const abandoned = page.client.sendRequest('worktree.ps')
      const id = idOf(page, index)
      deliverPart(page, id, 0, '{"a":')
      deliverError(page, id)
      settled.push(abandoned.catch(() => undefined))
    })
    const answer = page.client.sendRequest('worktree.ps')
    await expectAssembles(page, idOf(page, BRIDGE_MAX_PENDING_REQUESTS), answer)
    await Promise.all(settled)
  })
})

describe('bridge client caps', () => {
  it('refuses the request past the shell grant without a round trip', async () => {
    const page = startedPage()
    const answers: Promise<unknown>[] = []
    times(BRIDGE_MAX_PENDING_REQUESTS, () => answers.push(page.client.sendRequest('worktree.ps')))
    await expect(page.client.sendRequest('worktree.ps')).rejects.toThrow(
      BridgeClientCapExceededError
    )
    expect(page.sent).toHaveLength(1 + BRIDGE_MAX_PENDING_REQUESTS)
    page.client.close()
    await Promise.allSettled(answers)
  })

  it('frees the page slot when the subscribe frame never left the page', () => {
    let live = true
    const page = startedPage({
      send: () => {
        if (!live) {
          throw new Error('the port is gone')
        }
      }
    })
    live = false
    const onData = vi.fn()
    times(BRIDGE_MAX_SUBSCRIPTIONS, () => page.client.subscribe('terminal.stream', {}, onData))
    expect(onData).toHaveBeenCalledTimes(BRIDGE_MAX_SUBSCRIPTIONS)
    expect(onData.mock.calls.at(-1)?.[0]).toEqual(STREAM_ERROR)
    expect(page.diagnostics).toHaveLength(BRIDGE_MAX_SUBSCRIPTIONS)
    live = true
    page.client.subscribe('terminal.stream', {}, vi.fn())()
    expect(sentOfType(page, 'cancel')).toHaveLength(1)
  })

  it('refuses the subscription past the shell grant at the call site', () => {
    const page = startedPage()
    times(BRIDGE_MAX_SUBSCRIPTIONS, () => page.client.subscribe('terminal.stream', {}, vi.fn()))
    expect(() => page.client.subscribe('terminal.stream', {}, vi.fn())).toThrow(
      BridgeClientCapExceededError
    )
    expect(page.sent).toHaveLength(1 + BRIDGE_MAX_SUBSCRIPTIONS)
  })
})

describe('bridge client acks', () => {
  it('does not acknowledge later terminal frames ahead of an unparsed write', () => {
    const send = vi.fn(() => true)
    const subscriptions = new BridgeClientSubscriptions({
      send,
      onDroppedBinaryFrame: () => {}
    })
    const id = 'terminal-parser'
    let parsed: (() => void) | undefined
    subscriptions.open(id, 'terminal.subscribe', {}, (_payload, deferAck) => {
      if (deferAck) {
        parsed = deferAck()
      }
    })
    send.mockClear()
    subscriptions.deliver(
      {
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'event',
        id,
        seq: 1,
        payload: { type: 'data', chunk: 'text' }
      },
      BRIDGE_ACK_INTERVAL_BYTES
    )
    subscriptions.deliver(
      {
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'event',
        id,
        seq: 2,
        payload: { type: 'metadata' }
      },
      100
    )
    expect(send).not.toHaveBeenCalled()
    expect(parsed).toBeTypeOf('function')
    parsed?.()
    expect(send).toHaveBeenCalledExactlyOnceWith({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'ack',
      id,
      seq: 2
    })
  })

  it('stays well inside the window the shell ends a stream at', () => {
    expect(BRIDGE_ACK_INTERVAL_FRAMES * 4).toBeLessThanOrEqual(BRIDGE_MAX_UNACKED_FRAMES)
    expect(BRIDGE_ACK_INTERVAL_BYTES * 4).toBeLessThanOrEqual(BRIDGE_MAX_UNACKED_BYTES)
  })

  it('acks the last seq it read once the frame interval is due', () => {
    const { page, id } = subscribed()
    for (let seq = 1; seq < BRIDGE_ACK_INTERVAL_FRAMES; seq += 1) {
      page.deliver(eventFrame(id, seq, seq))
    }
    expect(sentOfType(page, 'ack')).toEqual([])
    page.deliver(eventFrame(id, BRIDGE_ACK_INTERVAL_FRAMES, 'last'))
    expect(sentOfType(page, 'ack')).toEqual([
      { v: BRIDGE_PROTOCOL_VERSION, type: 'ack', id, seq: BRIDGE_ACK_INTERVAL_FRAMES }
    ])
  })

  it('acks early when the bytes are due before the frames are', () => {
    const { page, id } = subscribed()
    const heavy = 'z'.repeat(BRIDGE_MAX_MESSAGE_BYTES - 1024)
    page.deliver(eventFrame(id, 1, heavy))
    page.deliver(eventFrame(id, 2, heavy))
    expect(sentOfType(page, 'ack')).toEqual([
      { v: BRIDGE_PROTOCOL_VERSION, type: 'ack', id, seq: 2 }
    ])
  })

  it('acks a frame whose listener throws, so a listener bug cannot wedge the stream', () => {
    const { page, id } = subscribed(() => {
      throw new Error('listener bug')
    })
    for (let seq = 1; seq <= BRIDGE_ACK_INTERVAL_FRAMES; seq += 1) {
      expect(() => page.deliver(eventFrame(id, seq, seq))).not.toThrow()
    }
    expect(
      page.diagnostics.filter((entry) => entry.kind === 'inbound-listener-threw')
    ).toHaveLength(BRIDGE_ACK_INTERVAL_FRAMES)
    expect(sentOfType(page, 'ack')).toHaveLength(1)
  })

  it('ignores an event for a stream it already disposed', () => {
    const onData = vi.fn()
    const { page, dispose, id } = subscribed(onData)
    dispose()
    dispose()
    page.deliver(eventFrame(id, 1, 'late'))
    expect(onData).not.toHaveBeenCalled()
    expect(sentOfType(page, 'cancel')).toHaveLength(1)
  })

  it('posts no cancel for a stream the shell ended before the page let go', () => {
    const { page, dispose, id } = subscribed()
    deliverEnd(page, id, 'closed')
    dispose()
    expect(sentOfType(page, 'cancel')).toEqual([])
  })

  // `host-worktree-refresh.ts` clears its live-stream flag off this result
  it('retires a stream the shell ended, tells the listener, and reports why', () => {
    const onData = vi.fn()
    const { page, id } = subscribed(onData)
    deliverEnd(page, id, 'overflow')
    page.deliver(eventFrame(id, 1, 'after the end'))
    expect(onData.mock.calls).toEqual([[STREAM_ERROR]])
    expect(page.diagnostics).toEqual([{ kind: 'stream-ended', reason: 'overflow' }])
    expect(sentOfType(page, 'cancel')).toEqual([])
  })
})

describe('bridge client binary frames', () => {
  const image = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
  const b64 = btoa(String.fromCharCode(...image))

  function binaryEvent(
    id: string,
    b64Image = b64,
    format: 'png' | 'jpeg' = 'png',
    frameSeq = 41,
    metadata: Record<string, number> = { imageWidth: 8 }
  ): BridgeHostMessage {
    const binary = { b64: b64Image, format, frameSeq, metadata }
    return { v: V, type: 'event', id, seq: 1, binary }
  }

  function screencast() {
    const page = startedPage()
    const onBinaryFrame = vi.fn()
    page.client.subscribe('browser.screencast', {}, vi.fn(), { onBinaryFrame })
    return { page, onBinaryFrame, id: idOf(page, 0) }
  }

  it('asks for binary only when a listener is there to read it', () => {
    const page = startedPage()
    page.client.subscribe('browser.screencast', {}, vi.fn())
    page.client.subscribe('browser.screencast', {}, vi.fn(), { onBinaryFrame: vi.fn() })
    const opened = sentOfType(page, 'subscribe')
    expect(opened[0]).not.toHaveProperty('wantsBinary')
    expect(opened[1]).toHaveProperty('wantsBinary', true)
  })

  it('decodes to the frame a native listener would have been handed, base64 kept beside it', () => {
    const { page, onBinaryFrame, id } = screencast()
    page.deliver(binaryEvent(id))
    expect(onBinaryFrame).toHaveBeenCalledWith({
      opcode: BrowserScreencastOpcode.Frame,
      seq: 41,
      format: 'png',
      metadata: { imageWidth: 8 },
      image,
      b64
    })
  })

  it('carries every metadata field the shell measured', () => {
    const { page, onBinaryFrame, id } = screencast()
    const metadata = {
      offsetTop: 1,
      pageScaleFactor: 2,
      deviceWidth: 3,
      deviceHeight: 4,
      imageWidth: 5,
      imageHeight: 6,
      scrollOffsetX: 7,
      scrollOffsetY: 8,
      timestamp: 9
    }
    page.deliver(binaryEvent(id, b64, 'jpeg', 0, metadata))
    expect(onBinaryFrame).toHaveBeenCalledWith(
      expect.objectContaining({ format: 'jpeg', seq: 0, metadata })
    )
  })

  it('drops a frame with no listener and one it cannot decode', () => {
    const page = startedPage()
    page.client.subscribe('browser.screencast', {}, vi.fn())
    page.deliver(binaryEvent(idOf(page, 0)))
    const onBinaryFrame = vi.fn()
    page.client.subscribe('browser.screencast', {}, vi.fn(), { onBinaryFrame })
    page.deliver(binaryEvent(idOf(page, 1), '!!not base64!!'))
    expect(onBinaryFrame).not.toHaveBeenCalled()
    expect(page.diagnostics).toEqual([
      { kind: 'binary-frame-dropped' },
      { kind: 'binary-frame-dropped' }
    ])
  })
})
