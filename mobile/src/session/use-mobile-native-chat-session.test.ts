import { act } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { deferredPromise } from '../test-support/deferred-promise'
import {
  useMobileNativeChatSession,
  type MobileNativeChatSession
} from './use-mobile-native-chat-session'

function message(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text: id }],
    timestamp: 1,
    source: 'transcript'
  }
}

const numbered = (prefix: string, length: number) =>
  Array.from({ length }, (_unused, index) => message(`${prefix}-${index}`))
const ids = (messages: readonly NativeChatMessage[]) => messages.map((entry) => entry.id)
const snapshot = (messages: NativeChatMessage[], extra: Record<string, unknown> = {}) => ({
  type: 'snapshot',
  messages,
  ...extra
})
const page = (messages: NativeChatMessage[], extra: Record<string, unknown> = {}) =>
  rpcOk({ messages, ...extra })
const READ_OPTIONS = expect.objectContaining({ budgetSpansConnect: true })
const readParams = (window: { limit: number; beforeOffset?: number }) => ({
  agent: 'claude',
  sessionId: 'session',
  ...window
})

/** A connected client whose subscribe hands the test the frame listener, after any `frames`.
 *  Reads never settle unless the test scripts them. */
function hostClient(...frames: unknown[]) {
  const client = rpcTestClient(() => new Promise<RpcResponse>(() => {}))
  let listener: (frame: unknown) => void = () => {}
  client.subscribe.mockImplementation((_method, _params, onData) => {
    listener = onData
    frames.forEach((frame) => onData(frame))
    return () => {}
  })
  return { client, emit: (frame: unknown) => act(async () => listener(frame)) }
}

/** A host whose first frame is a full 40-row window with older history behind a cursor. */
const windowHost = (prefix: string) =>
  hostClient(snapshot(numbered(prefix, 40), { hasMore: true, beforeOffset: 100 }))

/** Reads stay on the wire until `answer` lands the newest one. */
function holdReads(client: ReturnType<typeof hostClient>['client']) {
  const reads: ((response: RpcResponse) => void)[] = []
  client.sendRequest.mockImplementation(() => new Promise((resolve) => reads.push(resolve)))
  return (response: RpcResponse) =>
    act(async () => {
      reads.at(-1)?.(response)
      await Promise.resolve()
    })
}

async function mount(client: RpcClient) {
  const hook = await mountHookAsync<RpcClient | null, MobileNativeChatSession>(
    (source) =>
      useMobileNativeChatSession({
        client: source,
        sourceIdentity: 'host-a\0workspace-a',
        agent: 'claude',
        sessionId: 'session',
        transcriptPath: null
      }),
    client
  )
  return {
    get state() {
      return hook.current
    },
    swapClient: (next: RpcClient | null) => hook.rerenderAsync(next),
    loadEarlier: () =>
      act(async () => {
        hook.current.loadEarlier()
        await Promise.resolve()
      })
  }
}

describe('useMobileNativeChatSession', () => {
  it.each([true, false])(
    'preserves only post-response live changes while history waits (overlap: %s)',
    async (overlap) => {
      const cached = message('cached')
      const partial = message('reply')
      const history = { ...cached, blocks: [{ type: 'text' as const, text: 'fresh history' }] }
      const final = { ...partial, blocks: [{ type: 'text' as const, text: 'complete' }] }
      const response = [message('older'), history, partial, ...(overlap ? [] : [message('absent')])]
      const { client, emit } = hostClient(snapshot([cached, partial], { hasMore: true }))
      client.sendRequest.mockResolvedValue(page(response))
      const settled = deferredPromise<void>()
      const chat = await mount(client)
      await act(async () => {
        chat.state.loadEarlier(() => settled.promise)
      })
      await emit({ type: 'appended', messages: [final, message('suffix')] })
      await act(async () => settled.resolve())
      expect(chat.state.messages.find((m) => m.id === 'reply')).toEqual(final)
      expect(chat.state.messages.find((m) => m.id === 'cached')).toEqual(history)
      expect(ids(chat.state.messages)).toEqual(ids(response).concat('suffix'))
    }
  )

  it('drops an older-page response captured before transcript replacement', async () => {
    const { client, emit } = windowHost('old')
    const answer = holdReads(client)
    const chat = await mount(client)
    act(() => chat.state.loadEarlier())

    await emit({
      type: 'replacement',
      messages: [message('replacement')],
      hasMore: false,
      beforeOffset: 0
    })
    await answer(page([message('stale-page')], { hasMore: false, beforeOffset: 0 }))

    expect(ids(chat.state.messages)).toEqual(['replacement'])
    expect(chat.state.loadingEarlier).toBe(false)
  })

  it('drops an older-page response after the client source disappears', async () => {
    const { client } = windowHost('old')
    const answer = holdReads(client)
    const chat = await mount(client)
    act(() => chat.state.loadEarlier())
    await chat.swapClient(null)
    await answer(page([message('stale-page')]))

    // The retained window keeps rendering; the page that resolved afterwards must never land.
    expect(ids(chat.state.messages)).not.toContain('stale-page')
    expect(chat.state.messages).toHaveLength(40)
    expect(chat.state.status).toBe('idle')
    expect(chat.state.loadingEarlier).toBe(false)
  })

  it.each(['replacement', 'snapshot'] as const)(
    'can page again after an authoritative %s resets a maxed-out read window',
    async (frameType) => {
      const { client, emit } = windowHost('old')
      client.sendRequest.mockResolvedValue(
        page([message('older')], { hasMore: true, beforeOffset: 50 })
      )
      const chat = await mount(client)
      for (let index = 0; index < 33; index += 1) {
        await chat.loadEarlier()
      }
      const requestsAtCap = client.sendRequest.mock.calls.length

      await emit({
        type: frameType,
        messages: [message('authoritative')],
        hasMore: true,
        beforeOffset: 500
      })
      await chat.loadEarlier()

      expect(client.sendRequest).toHaveBeenCalledTimes(requestsAtCap + 1)
      expect(client.sendRequest).toHaveBeenLastCalledWith(
        'nativeChat.readSession',
        readParams({ limit: 60, beforeOffset: 500 }),
        READ_OPTIONS
      )
    }
  )

  it('keeps paged-in history across an auto-reconnect replay snapshot', async () => {
    // The transport replays the subscription after an in-place reconnect, so this is the newest
    // initial window again: it must merge, not truncate the grown history back to 40.
    const window = numbered('win', 40)
    const replay = snapshot(window, { hasMore: true, beforeOffset: 100 })
    const { client, emit } = hostClient(replay)
    client.sendRequest.mockResolvedValue(
      page(numbered('paged', 60), { hasMore: false, beforeOffset: 40 })
    )
    const chat = await mount(client)
    await chat.loadEarlier()
    expect(chat.state.messages).toHaveLength(100)

    await emit(replay)
    expect(chat.state.messages).toHaveLength(100)
    expect(chat.state.messages[0]?.id).toBe('paged-0')

    // A message that arrived while away merges in without pushing anything out.
    await emit({ ...replay, messages: [...window, message('live-1')] })
    expect(chat.state.messages).toHaveLength(101)
    expect(chat.state.messages[0]?.id).toBe('paged-0')
    expect(chat.state.messages.at(-1)?.id).toBe('live-1')
  })

  it('keeps the rows it shows when a replay window has moved past them', async () => {
    const window = numbered('win', 40)
    const { client, emit } = hostClient(snapshot(window, { hasMore: false, beforeOffset: 0 }))
    const chat = await mount(client)

    // The host's newest window now starts one row later; its `hasMore` is about that window.
    await emit(
      snapshot([...window.slice(1), message('live-1')], { hasMore: true, beforeOffset: 10 })
    )

    expect(ids(chat.state.messages)).toEqual([...ids(window), 'live-1'])
    expect(chat.state.hasMore).toBe(false)
  })

  it('drops paged rows that an authoritative replay says were removed', async () => {
    const window = numbered('win', 40)
    const { client, emit } = hostClient(snapshot(window, { hasMore: true, beforeOffset: 100 }))
    client.sendRequest.mockResolvedValue(
      page(numbered('paged', 60), { hasMore: false, beforeOffset: 40 })
    )
    const chat = await mount(client)
    await chat.loadEarlier()
    expect(chat.state.messages).toHaveLength(100)

    await emit(snapshot(window, { hasMore: false, beforeOffset: 0 }))

    expect(chat.state.messages).toEqual(window)
    expect(chat.state.hasMore).toBe(false)
  })

  it('clears a stale cursor when a replacement omits paging metadata', async () => {
    const { client, emit } = windowHost('win')
    const chat = await mount(client)

    await emit({ type: 'replacement', messages: numbered('new', 40) })
    act(() => chat.state.loadEarlier())

    expect(client.sendRequest).toHaveBeenCalledWith(
      'nativeChat.readSession',
      readParams({ limit: 100 }),
      READ_OPTIONS
    )
  })

  it('clears hasMore when a replaced window is shorter than the initial page', async () => {
    // Without paging metadata a replaced window is judged by its own length.
    const { client, emit } = windowHost('win')
    const chat = await mount(client)
    expect(chat.state.hasMore).toBe(true)

    await emit({ type: 'replacement', messages: [message('only')] })

    expect(chat.state.hasMore).toBe(false)
  })

  it('fences an in-flight older page when a merging replay re-cuts the byte cursor', async () => {
    const retained = numbered('win', 40)
    const { client, emit } = hostClient(snapshot(retained, { hasMore: true, beforeOffset: 100 }))
    const answer = holdReads(client)
    const chat = await mount(client)
    act(() => chat.state.loadEarlier())

    // Same rows but a new cursor: the in-flight page would write its stale cursor over it.
    await emit(snapshot(retained, { hasMore: true, beforeOffset: 250 }))
    await answer(page([message('stale-page')], { hasMore: true, beforeOffset: 40 }))

    expect(ids(chat.state.messages)).not.toContain('stale-page')
    expect(chat.state.loadingEarlier).toBe(false)
  })

  it('lands a page across a same-cursor replay, and flags a refused page until the next tap', async () => {
    const window = numbered('win', 40)
    const replay = snapshot(window, { hasMore: true, beforeOffset: 100 })
    const { client, emit } = hostClient(replay)
    const answer = holdReads(client)
    const chat = await mount(client)

    // A reconnect replays the same newest window while the page is out.
    act(() => chat.state.loadEarlier())
    await emit(replay)
    await answer(page([message('older')], { hasMore: true, beforeOffset: 40 }))
    expect(ids(chat.state.messages)).toEqual(['older', ...ids(window)])

    act(() => chat.state.loadEarlier())
    await answer(rpcFail('refused', 'refused'))
    expect(chat.state.olderPages).toBe('failed')
    expect(chat.state.loadingEarlier).toBe(false)
    act(() => chat.state.loadEarlier())
    expect(client.sendRequest).toHaveBeenCalledTimes(3)
    expect(chat.state.olderPages).toBe('loading')
  })

  it('keeps the base snapshot authoritative when a live append arrives first', async () => {
    const { client, emit } = hostClient()
    const chat = await mount(client)
    // An append landing first must not demote the real base snapshot to a reconnect replay.
    await emit({ type: 'appended', messages: [message('early-a'), message('early-b')] })
    await emit(
      snapshot([message('early-b'), message('base-c')], { hasMore: true, beforeOffset: 3 })
    )

    expect(ids(chat.state.messages)).toEqual(['early-b', 'base-c'])
  })

  it('keeps every row it shows while live output outgrows the first window', async () => {
    const window = numbered('window', 40)
    const { client, emit } = hostClient(snapshot(window, { hasMore: true, beforeOffset: 100 }))
    const answer = holdReads(client)
    const chat = await mount(client)

    // A reader scrolled up is looking at these rows; a busy turn must not push them out.
    act(() => chat.state.loadEarlier())
    await emit({ type: 'appended', messages: [message('live-1')] })
    expect(ids(chat.state.messages)).toEqual([...ids(window), 'live-1'])

    // The page asked for before that output still lands ahead of the rows it was read behind.
    await answer(page([message('older-page')], { hasMore: true, beforeOffset: 50 }))
    expect(ids(chat.state.messages)).toEqual(['older-page', ...ids(window), 'live-1'])
  })

  it('pages a growing tail from what the phone holds, not from the first window', async () => {
    // An older runtime sends no cursor.
    const { client, emit } = hostClient(snapshot(numbered('window', 40), { hasMore: true }))
    const chat = await mount(client)
    await emit({ type: 'appended', messages: numbered('live', 30) })

    act(() => chat.state.loadEarlier())

    // 70 rows held plus one page: a read of 100 would come back shorter than the list it replaces.
    expect(client.sendRequest).toHaveBeenLastCalledWith(
      'nativeChat.readSession',
      readParams({ limit: 130 }),
      READ_OPTIONS
    )
  })
})

describe('useMobileNativeChatSession transcriptLoading', () => {
  type Props = {
    client: RpcClient
    sessionId?: string
    agent?: string | null
    sourceIdentity?: string
  }
  const settledA = snapshot([message('a-1')], { hasMore: false })
  const PENDING = snapshot([], { hasMore: false, pending: true })

  async function mountAt(client: RpcClient) {
    const hook = await mountHookAsync(
      ({
        client: source,
        sessionId = 'session-a',
        agent = 'claude',
        sourceIdentity = 'host-a\0workspace-a'
      }: Props) => {
        const session = useMobileNativeChatSession({
          client: source,
          sourceIdentity,
          agent,
          sessionId,
          transcriptPath: null
        })
        return {
          sessionId,
          transcriptLoading: session.transcriptLoading,
          status: session.status,
          ids: ids(session.messages)
        }
      },
      { client }
    )
    let mark = 0
    return {
      latest: () => hook.current,
      /** Renders since the last `show`, or since mount. */
      renders: () => hook.renders.slice(mark),
      show: (props: Props) => {
        mark = hook.renders.length
        return hook.rerenderAsync(props)
      }
    }
  }

  it('reports loading on the very first render, before the subscription effect runs', async () => {
    // `status` starts at 'idle', which would pass an empty transcript off as real history.
    const view = await mountAt(hostClient().client)

    expect(view.renders()[0]).toMatchObject({ transcriptLoading: true, ids: [] })
  })

  it('re-reads instead of resurfacing a settled read when the same identity returns', async () => {
    const { client } = hostClient(settledA)
    const view = await mountAt(client)
    expect(view.latest()).toMatchObject({ status: 'ready', transcriptLoading: false })

    // Toggle out to the terminal view, then back.
    await view.show({ client, agent: null })
    await view.show({ client })

    expect(view.renders()[0]).toMatchObject({
      status: 'loading',
      transcriptLoading: true,
      ids: ['a-1']
    })
  })

  it('keeps the last settled list rendered while a swapped client re-reads', async () => {
    // A manual-retry reconnect swaps the client without moving the identity.
    const view = await mountAt(hostClient(settledA).client)
    expect(view.latest()).toMatchObject({ status: 'ready' })

    const reconnected = hostClient()
    await view.show({ client: reconnected.client })

    expect(view.renders()[0]).toMatchObject({
      status: 'loading',
      transcriptLoading: true,
      ids: ['a-1']
    })
    // Every commit, not just the first: the re-subscribe lands a commit later.
    expect([...new Set(view.renders().map((entry) => entry.ids.join(',')))]).toEqual(['a-1'])

    await reconnected.emit(snapshot([message('a-1'), message('a-2')], { hasMore: false }))
    expect(view.latest()).toMatchObject({
      status: 'ready',
      transcriptLoading: false,
      ids: ['a-1', 'a-2']
    })
  })

  it('keeps the retained transcript rendered when the stream reports an error', async () => {
    const { client, emit } = hostClient(settledA)
    const view = await mountAt(client)
    expect(view.latest()).toMatchObject({ status: 'ready', ids: ['a-1'] })

    await emit({ type: 'error', message: 'stream broke' })

    expect(view.latest()).toMatchObject({
      status: 'error',
      transcriptLoading: false,
      ids: ['a-1']
    })
  })

  it('never holds a cached list across a host/workspace source change', async () => {
    const view = await mountAt(
      hostClient(snapshot([message('source-a')], { hasMore: false })).client
    )

    await view.show({ client: hostClient().client, sourceIdentity: 'host-b\0workspace-b' })

    expect(view.renders()[0]).toMatchObject({ status: 'loading', ids: [] })
  })

  it('never hands out the previous session’s messages under the new session id', async () => {
    const { client } = hostClient()
    client.subscribe.mockImplementation((_method, params, onData) => {
      if ((params as { sessionId: string }).sessionId === 'session-a') {
        onData(settledA)
      }
      return () => {}
    })
    const view = await mountAt(client)
    await view.show({ client, sessionId: 'session-b' })

    // The effect that resets the list lands a commit later, so session-a's rows are still held.
    const underB = view.renders().filter((entry) => entry.sessionId === 'session-b')
    expect(underB.find((entry) => entry.ids.includes('a-1'))).toBeUndefined()
    expect(underB[0]).toMatchObject({ transcriptLoading: true, ids: [] })
  })

  it('settles the view but not the read on a pending snapshot', async () => {
    // The transcript file does not exist yet: not 'ready' history, not a forever spinner.
    const { client } = hostClient(PENDING)
    const view = await mountAt(client)

    expect(client.subscribe).toHaveBeenCalledWith(
      'nativeChat.subscribe',
      expect.objectContaining({ capabilities: { transcriptPending: 1 } }),
      expect.any(Function)
    )
    expect(view.latest()).toMatchObject({
      status: 'awaiting-transcript',
      transcriptLoading: true,
      ids: []
    })
  })

  it('takes the real snapshot after a pending one as this subscription’s base', async () => {
    const { client, emit } = hostClient(PENDING)
    const view = await mountAt(client)

    await emit(settledA)

    expect(view.latest()).toMatchObject({
      status: 'ready',
      transcriptLoading: false,
      ids: ['a-1']
    })
  })

  it('never captures a pending window over the retained transcript', async () => {
    const view = await mountAt(hostClient(settledA).client)

    // Same identity, fresh client, and this read finds no transcript file.
    await view.show({ client: hostClient(PENDING).client })

    // One more rebind reads retention back: it must still hold the real history.
    await view.show({ client: hostClient().client })

    expect(view.latest()).toMatchObject({ status: 'loading', ids: ['a-1'] })
  })
})
