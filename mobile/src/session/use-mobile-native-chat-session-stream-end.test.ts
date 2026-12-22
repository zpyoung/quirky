import { createElement, Fragment } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { mountHookAsync, mountTreeAsync } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import { RpcClientStreamRegistry } from '../transport/rpc-client-stream-registry'
import type { RpcResponse } from '../transport/types'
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

function streamed(id: string, result: unknown): RpcResponse {
  return { id, ok: true, streaming: true, result, _meta: { runtimeId: 'runtime-1' } }
}

type SentRequest = { id: string; method: string; params?: unknown }

function readSentRequest(value: unknown): SentRequest {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('id' in value) ||
    !('method' in value) ||
    typeof value.id !== 'string' ||
    typeof value.method !== 'string'
  ) {
    throw new Error('unexpected request shape')
  }
  return {
    id: value.id,
    method: value.method,
    params: 'params' in value ? value.params : undefined
  }
}

/** A connected client on `subscribe` whose reads never settle. */
function testClient(subscribe: RpcClient['subscribe']): RpcClient {
  return { ...rpcTestClient(() => new Promise<RpcResponse>(() => {})), subscribe }
}

/** A client whose host is the test: every subscribe's listener is kept, in order. */
function listenerClient() {
  const listeners: ((frame: unknown) => void)[] = []
  const subscribe = vi.fn<RpcClient['subscribe']>((_method, _params, onData) => {
    listeners.push(onData)
    return () => {}
  })
  return { client: testClient(subscribe), subscribe, listeners }
}

/** A host that, like the runtime, keys each feed by its token: a same-token subscribe ends the feed
 *  it replaces, and an unsubscribe ends whatever holds the token. Frames queue until `deliver`, so
 *  each end lands a round trip after the request that caused it. */
function evictingHost(): {
  client: RpcClient
  subscribe: ReturnType<typeof vi.fn<RpcClient['subscribe']>>
  deliver: () => Promise<void>
} {
  const live = new Map<string, (frame: unknown) => void>()
  let queued: (() => void)[] = []
  const subscribe = vi.fn<RpcClient['subscribe']>((_method, params, onData) => {
    const token =
      typeof params === 'object' && params !== null && 'subscriptionId' in params
        ? String(params.subscriptionId)
        : ''
    const replaced = live.get(token)
    live.set(token, onData)
    if (replaced) {
      queued.push(() => replaced({ type: 'end' }))
    }
    queued.push(() => onData({ type: 'snapshot', messages: [message('a')], hasMore: false }))
    return () => {
      const holder = live.get(token)
      live.delete(token)
      if (holder && holder !== onData) {
        queued.push(() => holder({ type: 'end' }))
      }
    }
  })
  const deliver = async (): Promise<void> => {
    // Bounded so a same-token fight between screens shows up as an ended feed, not a hang.
    for (let round = 0; round < 10 && queued.length > 0; round += 1) {
      const frames = queued
      queued = []
      await act(async () => {
        for (const frame of frames) {
          frame()
        }
      })
    }
  }
  return { client: testClient(subscribe), subscribe, deliver }
}

/** A paired host as the phone's real stream layer sees it: requests out, replies in. */
function directRig() {
  const sent: SentRequest[] = []
  let nextId = 0
  const registry = new RpcClientStreamRegistry({
    nextId: () => `rpc-${++nextId}`,
    getState: () => 'connected',
    sendFrame: (request) => {
      sent.push(readSentRequest(request))
      return true
    }
  })
  return {
    client: testClient(registry.subscribe.bind(registry)),
    sent,
    sentWith: (method: string) => sent.filter((request) => request.method === method),
    reply: (response: RpcResponse) =>
      act(async () => {
        registry.handleResponse(response)
      }),
    /** Drops and re-authenticates the socket, which replays its streams. */
    reconnect: () => {
      registry.markForReplay()
      registry.replayAfterAuthentication()
    }
  }
}

function tokenOf(params: unknown): unknown {
  return typeof params === 'object' && params !== null && 'subscriptionId' in params
    ? params.subscriptionId
    : undefined
}

type FeedProps = { client: RpcClient; agent?: string | null; sessionId?: string }

function useChatFeed({
  client,
  agent = 'claude',
  sessionId = 'session'
}: FeedProps): MobileNativeChatSession {
  return useMobileNativeChatSession({
    client,
    sourceIdentity: 'host-a\0workspace-a',
    agent,
    sessionId,
    transcriptPath: null
  })
}

describe('useMobileNativeChatSession host-ended stream', () => {
  it('settles a chat feed the host ended on a direct connection as an error, not ready', async () => {
    const rig = directRig()
    const hook = await mountHookAsync<FeedProps, MobileNativeChatSession>(useChatFeed, {
      client: rig.client
    })
    const [first] = rig.sentWith('nativeChat.subscribe')
    await rig.reply(
      streamed(first!.id, { type: 'snapshot', messages: [message('a')], hasMore: false })
    )
    expect(hook.current.status).toBe('ready')

    await rig.reply(streamed(first!.id, { type: 'end' }))

    expect(hook.current.status).toBe('error')
    expect(hook.current.transcriptLoading).toBe(false)
    // The conversation stays on screen; nothing reopens behind the user's back.
    expect(hook.current.messages.map((entry) => entry.id)).toEqual(['a'])
    expect(rig.sentWith('nativeChat.subscribe')).toHaveLength(1)
  })

  it('leaving and re-entering an ended direct chat resubscribes with a fresh token', async () => {
    const rig = directRig()
    const hook = await mountHookAsync<FeedProps, MobileNativeChatSession>(useChatFeed, {
      client: rig.client
    })
    const [first] = rig.sentWith('nativeChat.subscribe')
    await rig.reply(streamed(first!.id, { type: 'end' }))
    expect(hook.current.status).toBe('error')

    // Toggle to the terminal view and back.
    await hook.rerenderAsync({ client: rig.client, agent: null })
    await hook.rerenderAsync({ client: rig.client })
    const subscribes = rig.sentWith('nativeChat.subscribe')
    expect(subscribes).toHaveLength(2)
    expect(tokenOf(subscribes[1]!.params)).toMatch(/^claude:session:./)
    expect(tokenOf(subscribes[1]!.params)).not.toBe(tokenOf(first!.params))
    // The ended feed is already gone on the host, so leaving it names nothing.
    expect(rig.sentWith('nativeChat.unsubscribe')).toEqual([])
    expect(hook.current.status).toBe('loading')

    await rig.reply(
      streamed(subscribes[1]!.id, {
        type: 'snapshot',
        messages: [message('a'), message('b')],
        hasMore: false
      })
    )
    expect(hook.current.status).toBe('ready')
    expect(hook.current.messages.map((entry) => entry.id)).toEqual(['a', 'b'])
  })

  it('ignores an end on a stream it already closed itself', async () => {
    const { client, subscribe, listeners } = listenerClient()
    const hook = await mountHookAsync<FeedProps, MobileNativeChatSession>(useChatFeed, { client })
    await hook.rerenderAsync({ client, sessionId: 'other' })
    expect(subscribe).toHaveBeenCalledTimes(2)
    await act(async () =>
      listeners[1]!({ type: 'snapshot', messages: [message('a')], hasMore: false })
    )

    await act(async () => listeners[0]!({ type: 'end' }))

    expect(hook.current.status).toBe('ready')
    expect(subscribe).toHaveBeenCalledTimes(2)
  })
})

describe('useMobileNativeChatSession feeds across stacked screens', () => {
  async function mountStack(client: RpcClient, initial: string[]) {
    const states = new Map<string, MobileNativeChatSession>()
    function Screen({ name }: { name: string }): null {
      states.set(name, useChatFeed({ client }))
      return null
    }
    const stack = (screens: string[]) =>
      createElement(
        Fragment,
        null,
        ...screens.map((name) => createElement(Screen, { key: name, name }))
      )
    const renderer = await mountTreeAsync(stack(initial))
    return {
      status: (name: string) => states.get(name)?.status,
      show: (screens: string[]) => act(async () => renderer.update(stack(screens)))
    }
  }

  it('keeps both feeds live when a pushed screen opens the same chat, and after it pops', async () => {
    const host = evictingHost()
    const stack = await mountStack(host.client, ['under'])
    await host.deliver()
    expect(stack.status('under')).toBe('ready')

    // Resuming from agent history pushes a second screen for the same chat.
    await stack.show(['under', 'top'])
    await host.deliver()
    expect(stack.status('under')).toBe('ready')
    expect(stack.status('top')).toBe('ready')
    expect(host.subscribe).toHaveBeenCalledTimes(2)
    const [under, top] = host.subscribe.mock.calls
    expect(tokenOf(under![1])).not.toBe(tokenOf(top![1]))

    // Popping the pushed screen releases its own feed only.
    await stack.show(['under'])
    await host.deliver()
    expect(host.subscribe).toHaveBeenCalledTimes(2)
    expect(stack.status('under')).toBe('ready')
  })

  it('names each direct chat feed by its own token on replay and unsubscribe', async () => {
    const rig = directRig()
    const stack = await mountStack(rig.client, ['under', 'top'])
    const [under, top] = rig.sentWith('nativeChat.subscribe')
    expect(tokenOf(under!.params)).toMatch(/^claude:session:/)
    expect(tokenOf(top!.params)).toMatch(/^claude:session:/)
    expect(tokenOf(under!.params)).not.toBe(tokenOf(top!.params))

    rig.reconnect()
    const replayed = rig.sentWith('nativeChat.subscribe').slice(2)
    expect(replayed.map((request) => [request.id, tokenOf(request.params)])).toEqual([
      [under!.id, tokenOf(under!.params)],
      [top!.id, tokenOf(top!.params)]
    ])

    // The older screen leaves while the newer one stays: its unsubscribe must still be sent.
    await stack.show(['top'])
    expect(rig.sentWith('nativeChat.unsubscribe').map((request) => request.params)).toEqual([
      { subscriptionId: tokenOf(under!.params) }
    ])
  })
})
