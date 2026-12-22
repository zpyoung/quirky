import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isRpcDeliveryUnknown } from '../../transport/rpc-delivery-ambiguity'
import { BRIDGE_MAX_MESSAGE_BYTES } from './bridge-caps'
import { BRIDGE_PROTOCOL_VERSION } from './bridge-envelope'
import { createPageClient, idOf, readError } from './bridge-page-client-test-harness'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function startedPage(options?: Parameters<typeof createPageClient>[0]) {
  const page = createPageClient(options)
  page.start()
  return page
}

function pendingRequest() {
  const page = startedPage()
  const answer = page.client.sendRequest('worktree.ps')
  return { page, answer }
}

function subscribed(onData: (result: unknown) => void = () => undefined) {
  const page = startedPage()
  page.client.subscribe('terminal.stream', { terminal: 't1' }, onData)
  return { page, id: idOf(page, 0) }
}

function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((thrown: unknown) => thrown)
}

describe('bridge client refusals and send failures', () => {
  it('reports a frame its own reader will not take, and changes nothing', () => {
    const page = startedPage()
    page.deliverRaw('{ not json')
    page.deliverRaw(JSON.stringify({ v: 99, type: 'state' }))
    page.deliverRaw(`"${'z'.repeat(BRIDGE_MAX_MESSAGE_BYTES)}"`)
    expect(page.diagnostics).toEqual([
      { kind: 'refused', refusal: 'malformed-json' },
      { kind: 'refused', refusal: 'unrecognised-message' },
      { kind: 'refused', refusal: 'oversized' }
    ])
    expect(page.client.getState()).toBe('connected')
  })

  it('settles the request a reply it could not read was answering, on the same turn', async () => {
    const { page, answer } = pendingRequest()
    page.deliver({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'reply',
      id: idOf(page, 0),
      payload: { id: 'frame-1', ok: true }
    })
    const error = await rejection(answer)
    expect(readError(error).name).toBe('BridgeReplyRefusedError')
    expect(readError(error).message).toContain('unrecognised-message')
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    expect(page.diagnostics).toContainEqual({
      kind: 'refused',
      refusal: 'unrecognised-message'
    })
  })

  it('ends the stream an event it could not read belonged to, and cancels it at the shell', () => {
    const ended: unknown[] = []
    const { page, id } = subscribed((result) => ended.push(result))
    page.deliver({ v: BRIDGE_PROTOCOL_VERSION, type: 'event', id, seq: -1 })
    expect(page.diagnostics.map((diagnostic) => diagnostic.kind)).toEqual([
      'refused',
      'stream-failed'
    ])
    expect(ended).toHaveLength(1)
    expect(page.frames().at(-1)).toEqual({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'cancel',
      id,
      target: 'subscription'
    })
  })

  it('cancels nothing for a stream the shell has already retired', () => {
    const { page, id } = subscribed()
    const posted = page.frames().length
    page.deliver({ v: BRIDGE_PROTOCOL_VERSION, type: 'end', id, reason: 'closed' })
    page.deliver({ v: BRIDGE_PROTOCOL_VERSION, type: 'error', id, error: { message: 'gone' } })
    expect(page.frames()).toHaveLength(posted)
  })

  it('cannot settle a reply whose frame it never parsed, and nothing on the page can', async () => {
    const { page, answer } = pendingRequest()
    let settled = false
    void answer.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )
    page.deliverRaw(`{"v":1,"type":"reply","id":"${idOf(page, 0)}",`)
    page.deliverRaw(`"${'z'.repeat(BRIDGE_MAX_MESSAGE_BYTES)}"`)
    await Promise.resolve()
    expect(page.diagnostics).toEqual([
      { kind: 'refused', refusal: 'malformed-json' },
      { kind: 'refused', refusal: 'oversized' }
    ])
    expect(settled).toBe(false)
    page.client.close()
    const error = await rejection(answer)
    expect(readError(error).name).toBe('BridgeClientClosedError')
    expect(isRpcDeliveryUnknown(error)).toBe(true)
  })

  it('leaves a refused frame that names no open exchange to the diagnostic alone', async () => {
    const { page, answer } = pendingRequest()
    page.deliver({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'reply',
      id: 'ZZZZZZZZZZZZZZZZZZZZZZ',
      payload: { id: 'frame-1', ok: true }
    })
    expect(page.diagnostics).toEqual([{ kind: 'refused', refusal: 'unrecognised-message' }])
    page.deliver({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'reply',
      id: idOf(page, 0),
      payload: { id: 'frame-1', ok: true, result: 7, _meta: { runtimeId: 'runtime-a' } }
    })
    await expect(answer).resolves.toEqual({
      id: 'frame-1',
      ok: true,
      result: 7,
      _meta: { runtimeId: 'runtime-a' }
    })
  })

  it('fails a request whose frame never left the page, without the delivery mark', async () => {
    let live = true
    const page = createPageClient({
      send: () => {
        if (!live) {
          throw new Error('the port is gone')
        }
      }
    })
    page.start()
    live = false
    const answer = page.client.sendRequest('worktree.ps')
    const error = await rejection(answer)
    expect(readError(error).name).toBe('BridgeSendFailedError')
    expect(isRpcDeliveryUnknown(error)).toBe(false)
    expect(page.diagnostics.at(-1)).toEqual({
      kind: 'send-failed',
      error: expect.any(Error)
    })
  })
})
