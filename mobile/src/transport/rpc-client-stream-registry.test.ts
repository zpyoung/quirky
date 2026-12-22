import { describe, expect, it } from 'vitest'
import { RpcClientStreamRegistry } from './rpc-client-stream-registry'
import { READY_STREAM_RELEASE_METHODS } from './rpc-client-server-subscription'
import { encodeTerminalStreamFrame, TerminalStreamOpcode } from './terminal-stream-protocol'
import type { ConnectionState, RpcResponse } from './types'

type SentRequest = {
  id: string
  method: string
  params?: unknown
}

function createRegistry(initialState: ConnectionState = 'connected') {
  const sent: SentRequest[] = []
  let state = initialState
  let id = 0
  const registry = new RpcClientStreamRegistry({
    nextId: () => `rpc-${++id}`,
    getState: () => state,
    sendFrame: (request) => {
      if (state !== 'connected') {
        return false
      }
      sent.push(request as SentRequest)
      return true
    }
  })
  return {
    registry,
    sent,
    setState(next: ConnectionState) {
      state = next
    }
  }
}

function streamingResponse(id: string, result: unknown): RpcResponse {
  return {
    id,
    ok: true,
    streaming: true,
    result,
    _meta: { runtimeId: 'runtime-1' }
  }
}

function terminalOutput(streamId: number, chunk: string): Uint8Array {
  return encodeTerminalStreamFrame({
    opcode: TerminalStreamOpcode.Output,
    streamId,
    seq: 1,
    payload: new TextEncoder().encode(chunk)
  })
}

/** Streams the host names with an id in its `ready` reply. */
const READY_ID_STREAMS = [
  ['runtime.clientEvents.subscribe', 'runtime.clientEvents.unsubscribe', null],
  ['notifications.subscribe', 'notifications.unsubscribe', null],
  ['accounts.subscribe', 'accounts.unsubscribe', null],
  ['browser.screencast', 'browser.screencast.unsubscribe', { page: 'page-1' }]
] as const
const ALL_HELD_STREAMS = [
  ...READY_ID_STREAMS,
  ['session.tabs.subscribe', 'session.tabs.unsubscribe', { worktree: 'wt-1' }]
] as const

/** The reply that registers the stream on the host, which is what a held unsubscribe waits for. */
function hostRegistration(method: string, id: string, subscriptionId = `host:${id}`) {
  return streamingResponse(
    id,
    method === 'session.tabs.subscribe'
      ? { type: 'snapshot', tabs: [] }
      : { type: 'ready', subscriptionId }
  )
}

function paramsOf(sent: SentRequest[], method: string): unknown[] {
  return sent.filter((request) => request.method === method).map((request) => request.params)
}

describe('RpcClientStreamRegistry', () => {
  it('replays the latest terminal viewport without retaining stale stream routing', () => {
    const { registry, sent } = createRegistry()
    const events: unknown[] = []
    registry.subscribe(
      'terminal.subscribe',
      { terminal: 'term-1', viewport: { cols: 45, rows: 20 } },
      (event) => events.push(event)
    )
    const first = sent[0]!
    registry.handleResponse(streamingResponse(first.id, { type: 'subscribed', streamId: 7 }))
    registry.handleBinary(terminalOutput(7, 'before'))

    registry.updateTerminalViewport('term-1', { cols: 60, rows: 24 })
    registry.markForReplay()
    registry.replayAfterAuthentication()
    registry.handleBinary(terminalOutput(7, 'stale'))

    expect(sent[1]).toMatchObject({
      id: first.id,
      method: 'terminal.subscribe',
      params: { terminal: 'term-1', viewport: { cols: 60, rows: 24 } }
    })
    expect(events).toEqual([
      { type: 'subscribed', streamId: 7 },
      { type: 'data', streamId: 7, chunk: 'before' }
    ])
  })

  it.each([
    ['a streamed end', (id: string) => streamingResponse(id, { type: 'end' })],
    [
      'a final end reply',
      (id: string): RpcResponse => ({
        id,
        ok: true,
        result: { type: 'end' },
        _meta: { runtimeId: 'runtime-1' }
      })
    ],
    [
      'an error reply',
      (id: string): RpcResponse => ({
        id,
        ok: false,
        error: { code: 'runtime_error', message: 'failed' },
        _meta: { runtimeId: 'runtime-1' }
      })
    ]
  ])('sends no terminal unsubscribe when the listener disposes on %s', (_label, ending) => {
    const { registry, sent } = createRegistry()
    const events: unknown[] = []
    let dispose = (): void => {}
    dispose = registry.subscribe(
      'terminal.subscribe',
      { terminal: 'term-1', client: { id: 'phone', type: 'mobile' } },
      (event) => {
        events.push(event)
        // The session hook disposes synchronously on end/error; a slot-named unsubscribe here
        // would retire a newer same-slot stream on the host.
        dispose()
      }
    )
    const request = sent[0]!

    registry.handleResponse(ending(request.id))
    dispose()

    expect(events).toHaveLength(1)
    expect(sent).toEqual([request])
    expect(registry.size()).toBe(0)
  })

  it('does not replay a terminal stream the host already ended', () => {
    const { registry, sent, setState } = createRegistry()
    registry.subscribe(
      'terminal.subscribe',
      { terminal: 'term-1', client: { id: 'phone' } },
      () => {}
    )
    const request = sent[0]!
    registry.handleResponse(streamingResponse(request.id, { type: 'subscribed', streamId: 7 }))
    registry.handleResponse(streamingResponse(request.id, { type: 'end' }))

    setState('connecting')
    registry.markForReplay()
    setState('connected')
    registry.replayAfterAuthentication()

    expect(sent).toEqual([request])
  })

  it('unsubscribes a session tabs stream by its own request id', () => {
    const { registry, sent } = createRegistry()
    const disposeOlder = registry.subscribe(
      'session.tabs.subscribe',
      { worktree: 'wt-1' },
      () => {}
    )
    registry.subscribe('session.tabs.subscribe', { worktree: 'wt-1' }, () => {})
    const [older, newer] = sent
    registry.handleResponse(streamingResponse(older!.id, { type: 'snapshot', tabs: [] }))

    disposeOlder()

    // Without the request id the host sweeps every stream for the worktree, including the newer one.
    expect(sent[2]).toMatchObject({
      method: 'session.tabs.unsubscribe',
      params: { worktree: 'wt-1', subscriptionId: older!.id }
    })
    expect(newer!.id).not.toBe(older!.id)
    expect(sent).toHaveLength(3)
  })

  it('holds a session tabs unsubscribe until the host registers the stream', () => {
    const { registry, sent } = createRegistry()
    const events: unknown[] = []
    const dispose = registry.subscribe('session.tabs.subscribe', { worktree: 'wt-1' }, (event) =>
      events.push(event)
    )
    const subscribe = sent[0]!

    dispose()
    // Older hosts register only as they emit the first snapshot, so an earlier unsubscribe finds nothing.
    expect(sent).toHaveLength(1)

    registry.handleResponse(streamingResponse(subscribe.id, { type: 'snapshot', tabs: [] }))

    expect(sent[1]).toMatchObject({
      method: 'session.tabs.unsubscribe',
      params: { worktree: 'wt-1', subscriptionId: subscribe.id }
    })
    // A host that registered on arrival ends the stream; that end must not unsubscribe again.
    registry.handleResponse(streamingResponse(subscribe.id, { type: 'end' }))
    expect(sent).toHaveLength(2)
    expect(events).toEqual([])
    expect(registry.size()).toBe(0)
  })

  it.each(ALL_HELD_STREAMS)(
    'releases canceled %s callbacks while preserving late host cleanup',
    (method, cleanup, params) => {
      const { registry, sent } = createRegistry()
      const events: unknown[] = []
      const listener = (event: unknown) => events.push(event)
      const onBinaryFrame = () => events.push('binary')
      for (let index = 0; index < 64; index++) {
        registry.subscribe(method, params, listener, { onBinaryFrame })()
      }

      // Check the actual retaining roots: canceled starts can return without any reply.
      const streams = Reflect.get(registry, 'streams')
      expect(streams).toBeInstanceOf(Map)
      expect(streams.size).toBe(64)
      for (const stream of streams.values()) {
        expect(stream).toHaveProperty('cancelled', true)
        expect(stream).toHaveProperty('listener', undefined)
        expect(stream).toHaveProperty('onBinaryFrame', undefined)
      }

      const requests = [...sent]
      for (const request of requests) {
        registry.handleResponse(hostRegistration(method, request.id))
      }

      expect(events).toEqual([])
      expect(registry.size()).toBe(0)
      expect(paramsOf(sent, cleanup)).toEqual(
        requests.map((request) =>
          method === 'session.tabs.subscribe'
            ? { worktree: 'wt-1', subscriptionId: request.id }
            : { subscriptionId: `host:${request.id}` }
        )
      )
    }
  )

  describe.each(ALL_HELD_STREAMS)('canceled %s delivery', (method, cleanup, params) => {
    it('ignores late scrollback and terminal registration while waiting for host cleanup', () => {
      const { registry, sent } = createRegistry()
      const events: unknown[] = []
      registry.subscribe(method, params, (event) => events.push(event))()
      const request = sent[0]!

      expect(
        registry.handleResponse({
          id: request.id,
          ok: true,
          result: { type: 'scrollback', serialized: 'late' }
        })
      ).toBe(true)
      registry.handleResponse(streamingResponse(request.id, { type: 'subscribed', streamId: 41 }))
      registry.handleBinary(terminalOutput(41, 'late'))
      expect(events).toEqual([])
      expect(registry.size()).toBe(1)
      expect(sent).toHaveLength(1)

      registry.handleResponse(hostRegistration(method, request.id, 'late-host-id'))
      expect(sent[1]).toMatchObject({
        method: cleanup,
        params:
          method === 'session.tabs.subscribe'
            ? { worktree: 'wt-1', subscriptionId: request.id }
            : { subscriptionId: 'late-host-id' }
      })
      expect(registry.size()).toBe(0)
      expect(events).toEqual([])
    })

    it('does not replay a canceled opener queued before connection', () => {
      const { registry, sent, setState } = createRegistry('connecting')
      const events: unknown[] = []
      const dispose = registry.subscribe(method, params, (event) => events.push(event))

      dispose()
      dispose()
      registry.markForReplay()
      setState('connected')
      registry.replayAfterAuthentication()

      expect(sent).toEqual([])
      expect(events).toEqual([])
      expect(registry.size()).toBe(0)
    })
  })

  it('holds a session tabs unsubscribe again after a reconnect replays the stream', () => {
    const { registry, sent } = createRegistry()
    const dispose = registry.subscribe('session.tabs.subscribe', { worktree: 'wt-1' }, () => {})
    const subscribe = sent[0]!
    registry.handleResponse(streamingResponse(subscribe.id, { type: 'snapshot', tabs: [] }))

    registry.markForReplay()
    registry.replayAfterAuthentication()
    dispose()

    expect(sent.map((request) => request.method)).toEqual([
      'session.tabs.subscribe',
      'session.tabs.subscribe'
    ])
    registry.handleResponse(streamingResponse(subscribe.id, { type: 'snapshot', tabs: [] }))
    expect(sent[2]).toMatchObject({
      method: 'session.tabs.unsubscribe',
      params: { worktree: 'wt-1', subscriptionId: subscribe.id }
    })
  })

  it('drops a held session tabs unsubscribe when the subscribe fails or reconnects first', () => {
    const { registry, sent } = createRegistry()
    const events: unknown[] = []
    const disposeFailed = registry.subscribe(
      'session.tabs.subscribe',
      { worktree: 'wt-1' },
      (event) => events.push(event)
    )
    const disposeReplayed = registry.subscribe(
      'session.tabs.subscribe',
      { worktree: 'wt-2' },
      () => {}
    )
    const failed = sent[0]!
    disposeFailed()
    disposeReplayed()

    registry.handleResponse({
      id: failed.id,
      ok: false,
      error: { code: 'worktree_not_found', message: 'Worktree not found' }
    })
    registry.markForReplay()
    registry.replayAfterAuthentication()

    expect(sent).toHaveLength(2)
    expect(events).toEqual([])
    expect(registry.size()).toBe(0)
  })

  it('ends one transcript stream on dispose and leaves a sibling on the same socket (U-03)', () => {
    const { registry, sent } = createRegistry()
    const disposeFirst = registry.subscribe('agentSession.subscribe', { sessionId: 's1' }, () => {})
    registry.subscribe('agentSession.subscribe', { sessionId: 's2' }, () => {})
    const [first] = sent

    disposeFirst()
    expect(sent.at(-1)).toMatchObject({
      method: 'agentSession.unsubscribe',
      params: { sessionId: 's1', subscriptionId: first!.id }
    })
    expect(sent.filter((request) => request.method === 'agentSession.unsubscribe')).toHaveLength(1)
  })

  it('names the terminal request it sent when unsubscribing, and keeps the slot for older hosts', () => {
    const { registry, sent } = createRegistry()
    const dispose = registry.subscribe(
      'terminal.subscribe',
      { terminal: 'term-1', client: { id: 'phone-1', type: 'mobile' } },
      () => {}
    )
    const subscribe = sent[0]!

    dispose()

    expect(sent[1]).toMatchObject({
      method: 'terminal.unsubscribe',
      params: {
        subscriptionId: 'term-1:phone-1',
        client: { id: 'phone-1' },
        requestId: subscribe.id
      }
    })
  })

  it('releases a replayed browser stream replaced by a new one before its ready', () => {
    const { registry, sent } = createRegistry()
    registry.subscribe('browser.screencast', { page: 'page-1' }, () => {})
    const replayedId = sent[0]!.id
    registry.handleResponse(
      streamingResponse(replayedId, { type: 'ready', subscriptionId: 'page-1-old-connection' })
    )

    registry.markForReplay()
    registry.replayAfterAuthentication()
    registry.subscribe('browser.screencast', { page: 'page-2' }, () => {})
    const replacementId = sent.at(-1)!.id
    registry.handleResponse(
      streamingResponse(replayedId, { type: 'ready', subscriptionId: 'page-1-new-connection' })
    )
    registry.handleResponse(
      streamingResponse(replacementId, { type: 'ready', subscriptionId: 'page-2' })
    )

    expect(paramsOf(sent, 'browser.screencast.unsubscribe')).toEqual([
      { subscriptionId: 'page-1-new-connection' }
    ])
    expect(registry.size()).toBe(1)
  })

  describe.each(READY_ID_STREAMS)('%s ready id across a replay', (method, cleanup, params) => {
    const unsubscribes = (sent: SentRequest[]) => paramsOf(sent, cleanup)

    function subscribeReady() {
      const harness = createRegistry()
      const dispose = harness.registry.subscribe(method, params, () => {})
      const requestId = harness.sent[0]!.id
      harness.registry.handleResponse(
        streamingResponse(requestId, { type: 'ready', subscriptionId: 'old-connection-id' })
      )
      return { ...harness, dispose, requestId }
    }

    it('names the ready id when disposed after it', () => {
      const { sent, dispose } = subscribeReady()

      dispose()

      expect(unsubscribes(sent)).toEqual([{ subscriptionId: 'old-connection-id' }])
    })

    it('releases the replayed registration when disposed before its new ready', () => {
      const { registry, sent, dispose, requestId } = subscribeReady()

      registry.markForReplay()
      registry.replayAfterAuthentication()
      dispose()
      registry.handleResponse(
        streamingResponse(requestId, { type: 'ready', subscriptionId: 'new-connection-id' })
      )

      expect(unsubscribes(sent)).toEqual([{ subscriptionId: 'new-connection-id' }])
    })

    it('forgets the previous connection id when marked for replay', () => {
      const { registry, sent, dispose } = subscribeReady()

      registry.markForReplay()
      dispose()

      // A disposal while disconnected has nothing to name on the next connection.
      expect(unsubscribes(sent)).toEqual([])
      expect(registry.size()).toBe(0)
    })

    it('still releases a stream cancelled before its first ready', () => {
      const { registry, sent } = createRegistry()
      const dispose = registry.subscribe(method, params, () => {})
      const requestId = sent[0]!.id

      dispose()
      expect(unsubscribes(sent)).toEqual([])
      registry.handleResponse(
        streamingResponse(requestId, { type: 'ready', subscriptionId: 'first-id' })
      )

      expect(unsubscribes(sent)).toEqual([{ subscriptionId: 'first-id' }])
      expect(registry.size()).toBe(0)
    })

    it('sends one unsubscribe however often the stream is disposed', () => {
      const { registry, sent, dispose, requestId } = subscribeReady()

      registry.markForReplay()
      registry.replayAfterAuthentication()
      dispose()
      dispose()
      registry.handleResponse(
        streamingResponse(requestId, { type: 'ready', subscriptionId: 'new-connection-id' })
      )
      dispose()

      expect(unsubscribes(sent)).toEqual([{ subscriptionId: 'new-connection-id' }])
      expect(registry.size()).toBe(0)
    })
  })
})

// Iterates the mapping itself, so a method added to it is held to the same release.
describe.each([...READY_STREAM_RELEASE_METHODS])(
  'direct transport releases %s through the ready id',
  (method, release) => {
    it('releases once after ready, and once when the dispose beat the ready', () => {
      for (const disposeFirst of [false, true]) {
        const { registry, sent } = createRegistry()
        const dispose = registry.subscribe(method, null, () => {})
        if (disposeFirst) {
          dispose()
        }
        registry.handleResponse(hostRegistration(method, sent[0]!.id, 'host-id'))
        dispose()

        expect(sent.slice(1)).toEqual([
          expect.objectContaining({ method: release, params: { subscriptionId: 'host-id' } })
        ])
      }
    })
  }
)
