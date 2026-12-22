import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '../transport/types'
import { framesAfterInit, request } from './bridge-host-exchange.test-fixture'
import { harness, ID, OTHER, subscribeFrame, type Harness } from './bridge-host-test-harness'
import { BRIDGE_MAX_UNACKED_BYTES, BRIDGE_MAX_UNACKED_FRAMES } from './bridge-host-subscriptions'
import {
  bridgeId,
  clientFrame,
  createFakeRpcClient,
  flushBridge,
  rpcSuccess
} from './bridge-host-test-fakes'
import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_PENDING_REQUESTS,
  BRIDGE_MAX_REPLY_BYTES,
  BRIDGE_MAX_SUBSCRIPTIONS
} from './bridge/bridge-caps'
import { BridgeReplyAssembler } from './bridge/bridge-reply-chunking'

const OK = rpcSuccess('wire-1', 'ok')

function cancel(bridge: Harness, id: string, target: 'request' | 'subscription'): void {
  bridge.host.receive(clientFrame({ type: 'cancel', id, target }))
}

function fillRequests(bridge: Harness, offset = 0): void {
  for (let index = 0; index < BRIDGE_MAX_PENDING_REQUESTS; index += 1) {
    request(bridge, bridgeId(offset + index))
  }
}

function fillStreams(bridge: Harness): void {
  for (let index = 0; index < BRIDGE_MAX_SUBSCRIPTIONS; index += 1) {
    bridge.host.receive(subscribeFrame(bridgeId(index)))
  }
}

function eventsOf(bridge: Harness) {
  return bridge.frames().filter((frame) => frame.type === 'event')
}

describe('requests', () => {
  it('replays the arity the page used', () => {
    const bridge = harness({ ready: true })
    request(bridge, ID)
    request(bridge, OTHER, 'status.get', { params: undefined })
    request(bridge, bridgeId(3), 'status.get', { params: { a: 1 } })
    request(bridge, bridgeId(4), 'status.get', { options: { timeoutMs: 50 } })
    expect(bridge.client.requests.map((sent) => sent.args)).toEqual([
      ['status.get'],
      ['status.get'],
      ['status.get', { a: 1 }],
      ['status.get', undefined, { timeoutMs: 50 }]
    ])
  })

  it('carries a host failure through as data, _meta and error.data included', async () => {
    const bridge = harness({ ready: true })
    request(bridge, ID)
    const failure: RpcResponse = {
      id: 'wire-1',
      ok: false,
      error: { code: 'not_found', message: 'gone', data: { path: '/x' } },
      _meta: { runtimeId: 'runtime-a' }
    }
    bridge.client.requests[0]?.resolve(failure)
    await flushBridge()
    expect(bridge.last()).toEqual({ v: 1, type: 'reply', id: ID, payload: failure })
  })

  it('turns a rejection into the five-field capture, delivery mark and cause included', async () => {
    const bridge = harness({ ready: true })
    request(bridge, ID)
    const error = new TypeError('send failed')
    error.cause = new Error('socket closed')
    bridge.client.requests[0]?.reject(error)
    await flushBridge()
    expect(bridge.last()).toEqual({
      v: 1,
      type: 'error',
      id: ID,
      error: {
        category: 'TypeError',
        message: 'send failed',
        isRpcDeliveryUnknown: false,
        cause: { category: 'Error', message: 'socket closed', isRpcDeliveryUnknown: false }
      }
    })
  })

  it('answers a synchronous throw from the client and frees the slot', () => {
    const bridge = harness({
      ready: true,
      client: {
        ...createFakeRpcClient(),
        sendRequest: () => {
          throw new Error('no socket')
        }
      }
    })
    request(bridge, ID)
    request(bridge, ID)
    const thrown = { type: 'error', error: expect.objectContaining({ category: 'Error' }) }
    expect(framesAfterInit(bridge)).toEqual([
      expect.objectContaining(thrown),
      expect.objectContaining(thrown)
    ])
  })

  it('refuses an id already in flight without settling the exchange it collided with', async () => {
    const bridge = harness({ ready: true })
    request(bridge, ID)
    request(bridge, ID, 'other.get')
    expect(bridge.client.requests).toHaveLength(1)
    expect(bridge.last().type).toBe('error')
    bridge.client.requests[0]?.resolve(OK)
    await flushBridge()
    expect(bridge.last()).toEqual({ v: 1, type: 'reply', id: ID, payload: OK })
  })

  it('refuses a subscription id as a request id, because one ledger answers for both', () => {
    const bridge = harness()
    bridge.host.receive(subscribeFrame(ID))
    request(bridge, ID)
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.last().type).toBe('error')
  })

  it('admits exactly the in-flight cap and refuses the next', () => {
    const bridge = harness({ ready: true })
    fillRequests(bridge)
    expect(bridge.client.requests).toHaveLength(BRIDGE_MAX_PENDING_REQUESTS)
    expect(framesAfterInit(bridge)).toEqual([])
    request(bridge, bridgeId(BRIDGE_MAX_PENDING_REQUESTS), 'x.get')
    expect(bridge.client.requests).toHaveLength(BRIDGE_MAX_PENDING_REQUESTS)
    expect(bridge.last().type).toBe('error')
  })

  it('reopens a slot when a request settles', async () => {
    const bridge = harness({ ready: true })
    fillRequests(bridge)
    bridge.client.requests[0]?.resolve(OK)
    await flushBridge()
    request(bridge, bridgeId(BRIDGE_MAX_PENDING_REQUESTS), 'x.get')
    expect(bridge.client.requests).toHaveLength(BRIDGE_MAX_PENDING_REQUESTS + 1)
  })

  // `sendRequest` has no cancel, so the desktop still runs what a closed page asked for
  it('holds the cap against a page that closes between batches', async () => {
    const bridge = harness()
    fillRequests(bridge)
    bridge.host.receive(clientFrame({ type: 'close' }))
    bridge.host.receive(clientFrame({ type: 'ready' }))
    fillRequests(bridge, 100)
    expect(bridge.client.requests).toHaveLength(BRIDGE_MAX_PENDING_REQUESTS)
    expect(bridge.frames().filter((frame) => frame.type === 'error')).toHaveLength(
      BRIDGE_MAX_PENDING_REQUESTS
    )
    for (const sent of bridge.client.requests) {
      sent.resolve(OK)
    }
    await flushBridge()
    fillRequests(bridge, 200)
    expect(bridge.client.requests).toHaveLength(BRIDGE_MAX_PENDING_REQUESTS * 2)
  })

  it('stops answering a cancelled request without pretending the desktop stopped running it', async () => {
    const bridge = harness({ ready: true })
    request(bridge, ID)
    cancel(bridge, ID, 'request')
    bridge.client.requests[0]?.resolve(OK)
    await flushBridge()
    expect(framesAfterInit(bridge)).toEqual([])
  })
})

describe('replies too big for one frame', () => {
  async function replyTo(result: string) {
    const bridge = harness({ ready: true })
    request(bridge, ID, 'worktree.list')
    const payload = rpcSuccess('wire-1', result)
    bridge.client.requests[0]?.resolve(payload)
    await flushBridge()
    return { bridge, payload }
  }

  it('chunks and reassembles to the same payload', async () => {
    const { bridge, payload } = await replyTo('y'.repeat(BRIDGE_MAX_MESSAGE_BYTES * 2))
    const replies = bridge.frames()
    expect(replies.length).toBeGreaterThan(1)
    const assembler = new BridgeReplyAssembler()
    const assembled = replies.map((frame) =>
      frame.type === 'reply' ? assembler.accept(frame) : { status: 'pending' as const }
    )
    expect(assembled.at(-1)).toEqual({ status: 'complete', payload })
  })

  it('aborts the request over the reply ceiling rather than truncating an answer', async () => {
    const { bridge } = await replyTo('y'.repeat(BRIDGE_MAX_REPLY_BYTES + 1))
    const frame = bridge.last()
    expect(frame.type === 'error' && frame.error).toMatchObject({
      category: 'BridgeReplyUndeliverableError',
      isRpcDeliveryUnknown: false
    })
  })
})

describe('subscriptions', () => {
  it('forwards with the arity the recorder reads and streams events from seq 1', () => {
    const bridge = harness({ ready: true })
    bridge.host.receive(subscribeFrame(ID))
    expect(bridge.client.streams[0]?.method).toBe('terminal.subscribe')
    bridge.client.streams[0]?.emit({ chunk: 'a' })
    bridge.client.streams[0]?.emit({ chunk: 'b' })
    expect(framesAfterInit(bridge)).toEqual([
      { v: 1, type: 'event', id: ID, seq: 1, payload: { chunk: 'a' } },
      { v: 1, type: 'event', id: ID, seq: 2, payload: { chunk: 'b' } }
    ])
  })

  it('admits exactly the subscription cap and refuses the next', () => {
    const bridge = harness({ ready: true })
    fillStreams(bridge)
    expect(bridge.client.streams).toHaveLength(BRIDGE_MAX_SUBSCRIPTIONS)
    expect(framesAfterInit(bridge)).toEqual([])
    bridge.host.receive(subscribeFrame(bridgeId(BRIDGE_MAX_SUBSCRIPTIONS)))
    expect(bridge.client.streams).toHaveLength(BRIDGE_MAX_SUBSCRIPTIONS)
    expect(bridge.last().type).toBe('error')
  })

  it('reopens a slot when a stream is cancelled', () => {
    const bridge = harness({ ready: true })
    fillStreams(bridge)
    cancel(bridge, bridgeId(0), 'subscription')
    bridge.host.receive(subscribeFrame(bridgeId(BRIDGE_MAX_SUBSCRIPTIONS)))
    expect(bridge.client.streams).toHaveLength(BRIDGE_MAX_SUBSCRIPTIONS + 1)
  })

  it('unsubscribes on cancel, says so, and delivers nothing after', () => {
    const bridge = harness({ ready: true })
    bridge.host.receive(subscribeFrame(ID))
    bridge.client.streams[0]?.emit({ chunk: 'a' })
    cancel(bridge, ID, 'subscription')
    expect(bridge.client.streams[0]?.unsubscribes).toBe(1)
    expect(bridge.last()).toEqual({ v: 1, type: 'end', id: ID, reason: 'unsubscribed' })
    bridge.client.streams[0]?.emit({ chunk: 'b' })
    expect(eventsOf(bridge)).toHaveLength(1)
  })

  it('answers a client whose subscribe throws and holds no slot', () => {
    const bridge = harness({
      client: {
        ...createFakeRpcClient(),
        subscribe: () => {
          throw new Error('no socket')
        }
      }
    })
    bridge.host.receive(subscribeFrame(ID))
    expect(bridge.last().type).toBe('error')
    bridge.host.receive(subscribeFrame(ID))
    expect(bridge.frames()).toHaveLength(2)
  })

  it('unsubscribes a stream that overflowed inside subscribe, exactly once', () => {
    let unsubscribes = 0
    const bridge = harness({
      ready: true,
      client: {
        ...createFakeRpcClient(),
        subscribe: (_method, _params, onData) => {
          onData('z'.repeat(BRIDGE_MAX_MESSAGE_BYTES))
          return () => {
            unsubscribes += 1
          }
        }
      }
    })
    bridge.host.receive(subscribeFrame(ID))
    expect(framesAfterInit(bridge)).toEqual([{ v: 1, type: 'end', id: ID, reason: 'overflow' }])
    expect(unsubscribes).toBe(1)
  })
})

describe('backpressure', () => {
  // not a terminal method: terminal output is coalesced instead of ending at the window
  const WINDOWED = 'session.tabs.subscribe'
  const CHUNK = 'z'.repeat(BRIDGE_MAX_MESSAGE_BYTES - 1024)
  const OVERFLOW = { v: 1, type: 'end', id: ID, reason: 'overflow' }

  function windowed(): Harness {
    const bridge = harness({ ready: true })
    bridge.host.receive(subscribeFrame(ID, WINDOWED))
    return bridge
  }

  function emit(bridge: Harness, times: number, chunk?: string): void {
    for (let index = 0; index < times; index += 1) {
      bridge.client.streams[0]?.emit(chunk ?? { n: index })
    }
  }

  function ack(bridge: Harness, seq: number): void {
    bridge.host.receive(clientFrame({ type: 'ack', id: ID, seq }))
  }

  it('sends exactly the unacked frame window and then ends with overflow', () => {
    const bridge = windowed()
    emit(bridge, BRIDGE_MAX_UNACKED_FRAMES)
    expect(eventsOf(bridge)).toHaveLength(BRIDGE_MAX_UNACKED_FRAMES)
    emit(bridge, 1)
    expect(bridge.last()).toEqual(OVERFLOW)
    expect(bridge.client.streams[0]?.unsubscribes).toBe(1)
  })

  it('reopens the window on ack', () => {
    const bridge = windowed()
    emit(bridge, BRIDGE_MAX_UNACKED_FRAMES)
    ack(bridge, BRIDGE_MAX_UNACKED_FRAMES)
    emit(bridge, 1)
    expect(eventsOf(bridge)).toHaveLength(BRIDGE_MAX_UNACKED_FRAMES + 1)
    expect(eventsOf(bridge).at(-1)).toMatchObject({ seq: BRIDGE_MAX_UNACKED_FRAMES + 1 })
  })

  it('acks only up to the seq it was given', () => {
    const bridge = windowed()
    emit(bridge, BRIDGE_MAX_UNACKED_FRAMES)
    ack(bridge, 1)
    emit(bridge, 1)
    expect(eventsOf(bridge)).toHaveLength(BRIDGE_MAX_UNACKED_FRAMES + 1)
    emit(bridge, 1)
    expect(bridge.last()).toEqual(OVERFLOW)
  })

  it('ends on the unacked byte window well before the frame window is reached', () => {
    const bridge = windowed()
    const ended = (): boolean => (bridge.posted.at(-1) ?? '').includes('"type":"end"')
    for (let index = 0; index < BRIDGE_MAX_UNACKED_FRAMES && !ended(); index += 1) {
      emit(bridge, 1, CHUNK)
    }
    const events = bridge.posted.length - 1
    expect(events).toBeLessThan(BRIDGE_MAX_UNACKED_FRAMES)
    const eventBytes = bridge.posted
      .slice(0, events)
      .reduce((total, json) => total + json.length, 0)
    // brackets the window: what was sent fits, and one more frame would not have
    expect(eventBytes).toBeLessThanOrEqual(BRIDGE_MAX_UNACKED_BYTES)
    expect(eventBytes + CHUNK.length).toBeGreaterThan(BRIDGE_MAX_UNACKED_BYTES)
    expect(bridge.last()).toEqual(OVERFLOW)
  })

  it('reopens the byte window on ack, not just the frame window', () => {
    const bridge = windowed()
    const fits = Math.floor(BRIDGE_MAX_UNACKED_BYTES / (CHUNK.length + 128))
    emit(bridge, fits, CHUNK)
    expect(eventsOf(bridge)).toHaveLength(fits)
    ack(bridge, fits)
    emit(bridge, fits, CHUNK)
    // the frame window stays far off, so only releasing the acked bytes lets batch two through
    expect(fits * 2).toBeLessThan(BRIDGE_MAX_UNACKED_FRAMES)
    expect(eventsOf(bridge)).toHaveLength(fits * 2)
    expect(bridge.frames().some((frame) => frame.type === 'end')).toBe(false)
  })

  it('ends rather than posting an event the page would refuse as oversized', () => {
    const bridge = windowed()
    emit(bridge, 1, 'z'.repeat(BRIDGE_MAX_MESSAGE_BYTES))
    expect(bridge.last()).toEqual(OVERFLOW)
  })

  it('keeps each stream on its own window', () => {
    const bridge = windowed()
    bridge.host.receive(subscribeFrame(OTHER, WINDOWED))
    emit(bridge, BRIDGE_MAX_UNACKED_FRAMES + 1)
    bridge.client.streams[1]?.emit({ n: 0 })
    expect(bridge.last()).toEqual({ v: 1, type: 'event', id: OTHER, seq: 1, payload: { n: 0 } })
  })
})

describe('teardown', () => {
  function busy(): Harness {
    const bridge = harness({ ready: true })
    request(bridge, ID)
    bridge.host.receive(subscribeFrame(OTHER))
    return bridge
  }

  it('rejects every pending as delivery-unknown, ends every stream, and refuses later frames', async () => {
    const bridge = busy()
    bridge.host.dispose()
    expect(framesAfterInit(bridge)).toEqual([
      {
        v: 1,
        type: 'error',
        id: ID,
        error: {
          category: 'BridgeHostDisposedError',
          code: 'bridge_host_disposed',
          message: 'the page bridge was torn down before this request answered',
          isRpcDeliveryUnknown: true
        }
      },
      { v: 1, type: 'end', id: OTHER, reason: 'closed' }
    ])
    expect(bridge.client.streams[0]?.unsubscribes).toBe(1)
    bridge.client.requests[0]?.resolve(OK)
    bridge.client.streams[0]?.emit({ chunk: 'a' })
    request(bridge, bridgeId(9))
    bridge.host.receive(subscribeFrame(bridgeId(10)))
    bridge.host.receive(clientFrame({ type: 'notify', name: 'foreground' }))
    bridge.host.receive(clientFrame({ type: 'ready' }))
    await flushBridge()
    expect(bridge.frames()).toHaveLength(3)
    expect(bridge.client.requests).toHaveLength(1)
    expect(bridge.client.streams).toHaveLength(1)
    expect(bridge.client.foregroundCalls).toEqual([])
    expect(bridge.diagnostics).toEqual(
      Array.from({ length: 4 }, () => ({ kind: 'frame-after-dispose' }))
    )
  })

  it('is idempotent', () => {
    const bridge = harness({ ready: true })
    bridge.host.receive(subscribeFrame(ID))
    bridge.host.dispose()
    bridge.host.dispose()
    expect(bridge.frames()).toHaveLength(2)
    expect(bridge.client.streams[0]?.unsubscribes).toBe(1)
  })

  it('settles what the page owned on close without answering a page that said goodbye', async () => {
    const bridge = busy()
    bridge.host.receive(clientFrame({ type: 'close' }))
    expect(framesAfterInit(bridge)).toEqual([])
    expect(bridge.client.streams[0]?.unsubscribes).toBe(1)
    bridge.client.requests[0]?.resolve(OK)
    bridge.client.streams[0]?.emit({ chunk: 'a' })
    await flushBridge()
    expect(framesAfterInit(bridge)).toEqual([])
  })

  it('answers the document that loads in after a close, rather than latching shut', () => {
    const bridge = harness()
    bridge.host.receive(clientFrame({ type: 'close' }))
    bridge.host.receive(clientFrame({ type: 'ready' }))
    expect(bridge.last().type).toBe('init')
    expect(bridge.client.stateListeners()).toBe(1)
    request(bridge, ID)
    expect(bridge.client.requests).toHaveLength(1)
    bridge.client.pushState('reconnecting')
    expect(bridge.last()).toMatchObject({ type: 'state', connection: { state: 'reconnecting' } })
    expect(bridge.diagnostics).toEqual([])
  })

  it('forwards no straggler from the document that said goodbye', () => {
    const bridge = harness()
    bridge.host.receive(clientFrame({ type: 'close' }))
    request(bridge, ID)
    bridge.host.receive(subscribeFrame(OTHER))
    bridge.host.receive(clientFrame({ type: 'notify', name: 'foreground' }))
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.client.streams).toHaveLength(0)
    expect(bridge.client.foregroundCalls).toEqual([])
    expect(bridge.posted).toHaveLength(0)
    expect(bridge.diagnostics).toEqual(
      Array.from({ length: 3 }, () => ({ kind: 'frame-after-close' }))
    )
  })

  // a `state` posted here would reach the replacement document before its own `init`
  it('posts nothing into a view that belongs to no document yet', () => {
    const bridge = harness()
    bridge.host.receive(clientFrame({ type: 'close' }))
    bridge.client.pushState('reconnecting')
    bridge.client.pushState('connected')
    expect(bridge.posted).toHaveLength(0)
    expect(bridge.diagnostics).toEqual([])
  })
})
