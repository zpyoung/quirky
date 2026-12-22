import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import type { RpcClient } from '../transport/rpc-client'
import { RpcClientStreamRegistry } from '../transport/rpc-client-stream-registry'
import type { ConnectionState } from '../transport/types'
import {
  forgetMobileHostAgents,
  mobileHostAgentsVersion,
  mobilePluginAgentName
} from './mobile-host-agent-directory'
import { mobileHostAgentFeed } from './mobile-host-agent-feed'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

const stored = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => stored.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void stored.set(key, value))
  }
}))

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')

const STREAM = 'agentSession.subscribeAvailability'

/** A host behind the client's real stream registry, which drops a stream it sees terminated. */
function fakeHost() {
  let state: (value: ConnectionState) => void = () => {}
  let connection: ConnectionState = 'connected'
  let name = 'Pi-Bolt'
  let nextId = 0
  const sent: { id: string; method: string }[] = []
  const registry = new RpcClientStreamRegistry({
    nextId: () => `rpc-${++nextId}`,
    getState: () => connection,
    sendFrame: (request) => {
      sent.push(request)
      return true
    }
  })
  const opened = () => sent.filter((request) => request.method === STREAM)
  const reply = (result: unknown) =>
    registry.handleResponse({ id: opened().at(-1)!.id, ok: true, streaming: true, result })
  const released = vi.fn()
  const sendRequest = vi.fn(async () => ({
    ok: true,
    result: { agents: [pluginAgentRow(AGENT, { displayName: name })] }
  }))
  const subscribe = vi.fn((method: string, params: unknown, listener: (value: unknown) => void) => {
    const dispose = registry.subscribe(method, params, listener)
    return () => {
      released()
      dispose()
    }
  })
  const onStateChange = vi.fn((listener: typeof state) => {
    state = listener
    return () => {}
  })
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reaches only these three.
    client: { sendRequest, subscribe, onStateChange } as unknown as RpcClient,
    sendRequest,
    subscribe,
    released,
    opened: () => opened().length,
    live: () => registry.size(),
    end: () => reply({ type: 'end' }),
    fail: (code = 'internal_error') =>
      registry.handleResponse({
        id: opened().at(-1)!.id,
        ok: false,
        error: { code, message: 'refused' }
      }),
    rename: (next: string) => {
      name = next
    },
    push: (rosterRevision: number, agents: unknown[] = []) =>
      reply({ type: 'availability', agents, rosterRevision }),
    setState: (next: ConnectionState) => {
      connection = next
      if (next !== 'connected') {
        registry.markForReplay()
      }
      state(next)
      if (next === 'connected') {
        registry.replayAfterAuthentication()
      }
    }
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  forgetMobileHostAgents()
  stored.clear()
})

describe('the phone host agent feed', () => {
  it('opens one stream and reads the list again only when the roster revision changes', async () => {
    const host = fakeHost()
    const feed = mobileHostAgentFeed(host.client, 'host-1')
    feed.subscribe(() => {})
    feed.subscribe(() => {})
    expect(mobileHostAgentFeed(host.client, 'host-1')).toBe(feed)
    expect(host.subscribe).toHaveBeenCalledTimes(1)
    expect(feed.getSnapshot().agents).toBeNull()

    host.push(1)
    await settle()
    host.push(1)
    await settle()
    expect(host.sendRequest).toHaveBeenCalledTimes(1)
    expect(feed.getSnapshot().rosterChanges).toBe(0)
    expect(mobilePluginAgentName(AGENT, 'host-1')).toBe('Pi-Bolt')

    host.rename('Pi-Bolt 2')
    host.push(2)
    await settle()
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
    expect(feed.getSnapshot().rosterChanges).toBe(1)
    expect(feed.getSnapshot().agents?.get(AGENT)?.displayName).toBe('Pi-Bolt 2')
    expect(mobilePluginAgentName(AGENT, 'host-1')).toBe('Pi-Bolt 2')
  })

  it('reads again after a reconnect, whose host may count from the same revision', async () => {
    const host = fakeHost()
    mobileHostAgentFeed(host.client, 'host-1').subscribe(() => {})
    host.push(1)
    await settle()
    host.setState('disconnected')
    host.setState('connected')
    host.push(1)
    await settle()
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('tells every reader its copy is old after a reconnect, whatever the revision', async () => {
    const host = fakeHost()
    const feed = mobileHostAgentFeed(host.client, 'host-1')
    feed.subscribe(() => {})
    host.push(1)
    await settle()
    host.setState('disconnected')
    host.setState('connected')
    host.push(1)
    expect(feed.getSnapshot().rosterChanges).toBe(1)
    host.push(1)
    expect(feed.getSnapshot().rosterChanges).toBe(1)
  })

  it('keeps the latest availability', () => {
    const host = fakeHost()
    const feed = mobileHostAgentFeed(host.client, 'host-1')
    feed.subscribe(() => {})
    host.push(1, [{ agent: AGENT, state: 'refused', detail: { kind: 'plugin-off' } }])
    expect(feed.getSnapshot().availability?.get(AGENT)).toEqual({
      agent: AGENT,
      state: 'refused',
      detail: { kind: 'plugin-off' }
    })
  })

  it("leaves the names' version alone for a host with no plugin agents", async () => {
    const host = fakeHost()
    host.sendRequest.mockResolvedValue({
      ok: true,
      result: { agents: [pluginAgentRow('claude')] }
    })
    const feed = mobileHostAgentFeed(host.client, 'host-1')
    feed.subscribe(() => {})
    const version = mobileHostAgentsVersion()
    host.push(1)
    await settle()
    expect(feed.getSnapshot().agents?.has('claude')).toBe(true)
    expect(mobileHostAgentsVersion()).toBe(version)
  })

  it('still publishes the list that takes the last plugin agent away', async () => {
    const host = fakeHost()
    mobileHostAgentFeed(host.client, 'host-1').subscribe(() => {})
    host.push(1)
    await settle()
    const version = mobileHostAgentsVersion()
    host.sendRequest.mockResolvedValue({ ok: true, result: { agents: [] } })
    host.push(2)
    await settle()
    expect(mobileHostAgentsVersion()).toBe(version + 1)
  })

  it('keeps the names it learned for the next launch of the app', async () => {
    const host = fakeHost()
    mobileHostAgentFeed(host.client, 'host-1').subscribe(() => {})
    host.push(1)
    await settle()
    expect([...stored.values()]).toEqual([JSON.stringify({ [AGENT]: { name: 'Pi-Bolt' } })])

    forgetMobileHostAgents()
    mobileHostAgentFeed(fakeHost().client, 'host-1').subscribe(() => {})
    await settle()
    expect(mobilePluginAgentName(AGENT, 'host-1')).toBe('Pi-Bolt')
  })
})

describe('a list read that fails', () => {
  afterEach(() => vi.useRealTimers())

  async function openWithFailingReads(failures: number) {
    vi.useFakeTimers()
    const host = fakeHost()
    for (let index = 0; index < failures; index += 1) {
      host.sendRequest.mockRejectedValueOnce(new Error('timeout'))
    }
    const feed = mobileHostAgentFeed(host.client, 'host-1')
    const unsubscribe = feed.subscribe(() => {})
    host.push(1)
    await vi.advanceTimersByTimeAsync(0)
    return { host, feed, unsubscribe }
  }

  it('is retried by itself, further apart each time, until it succeeds', async () => {
    const { host, feed } = await openWithFailingReads(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(host.sendRequest).toHaveBeenCalledTimes(3)
    expect(feed.getSnapshot().agents?.get(AGENT)?.displayName).toBe('Pi-Bolt')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is retried at most every 30 seconds', async () => {
    const { host } = await openWithFailingReads(100)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const before = host.sendRequest.mock.calls.length
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(host.sendRequest.mock.calls.length - before).toBe(10)
  })

  it('stops being retried once the host disconnects', async () => {
    const { host } = await openWithFailingReads(100)
    host.setState('disconnected')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('stops once nothing reads the feed, and is made again for the next reader', async () => {
    const { host, feed, unsubscribe } = await openWithFailingReads(1)
    unsubscribe()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.sendRequest).toHaveBeenCalledTimes(1)

    feed.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
    expect(feed.getSnapshot().agents?.get(AGENT)?.displayName).toBe('Pi-Bolt')
  })

  it('waits for the scheduled retry when a frame brings nothing newer', async () => {
    const { host } = await openWithFailingReads(100)
    host.push(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(host.sendRequest).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
    host.push(1)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(host.sendRequest).toHaveBeenCalledTimes(3)
  })

  it('is read at once for a newer roster revision', async () => {
    const { host } = await openWithFailingReads(100)
    host.push(2)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('is read at once on a new connection', async () => {
    const { host } = await openWithFailingReads(100)
    host.setState('disconnected')
    host.setState('connected')
    host.push(1)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('is read at once on a reopened stream, even after a retry that ran without one', async () => {
    const { host } = await openWithFailingReads(100)
    host.end()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(host.opened()).toBe(2)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
    host.push(1)
    expect(host.sendRequest).toHaveBeenCalledTimes(3)
  })

  it('drops its retry when a newer read starts', async () => {
    const { host } = await openWithFailingReads(1)
    host.push(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
  })
})

describe('a stream the host drops', () => {
  afterEach(() => vi.useRealTimers())

  async function openStream() {
    vi.useFakeTimers()
    const host = fakeHost()
    const feed = mobileHostAgentFeed(host.client, 'host-1')
    const unsubscribe = feed.subscribe(() => {})
    host.push(1)
    await vi.advanceTimersByTimeAsync(0)
    return { host, feed, unsubscribe }
  }

  it.each(['fail', 'end'] as const)(
    'is opened again after a %s, and the list read again',
    async (drop) => {
      const { host, feed } = await openStream()
      host[drop]()
      expect(host.live()).toBe(0)
      expect(host.released).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(999)
      expect(host.opened()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(host.opened()).toBe(2)

      host.rename('Pi-Bolt 2')
      host.push(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(feed.getSnapshot().agents?.get(AGENT)?.displayName).toBe('Pi-Bolt 2')
      expect(feed.getSnapshot().rosterChanges).toBe(1)
    }
  )

  it('is opened further apart each time, at most every 30 seconds, until it answers', async () => {
    const { host } = await openStream()
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      const before = host.opened()
      host.fail()
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(host.opened()).toBe(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(host.opened()).toBe(before + 1)
    }
    host.push(1)
    host.fail()
    const before = host.opened()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(host.opened()).toBe(before + 1)
  })

  it('keeps its delay when another reader arrives', async () => {
    const { host, feed } = await openStream()
    host.fail()
    feed.subscribe(() => {})
    expect(host.opened()).toBe(1)
  })

  it('is opened at once after a reconnect', async () => {
    const { host } = await openStream()
    host.fail()
    host.setState('disconnected')
    expect(vi.getTimerCount()).toBe(0)
    host.setState('connected')
    expect(host.opened()).toBe(2)
    expect(host.live()).toBe(1)
  })

  it.each(['method_not_found', 'forbidden'])(
    'is not retried on the same connection after %s',
    async (code) => {
      const { host } = await openStream()
      host.fail(code)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(host.opened()).toBe(1)
      expect(vi.getTimerCount()).toBe(0)

      host.setState('disconnected')
      host.setState('connected')
      expect(host.opened()).toBe(2)
    }
  )

  it('is left closed once nothing reads the feed, and opened for the next reader', async () => {
    const { host, feed, unsubscribe } = await openStream()
    host.fail()
    unsubscribe()
    expect(vi.getTimerCount()).toBe(0)
    host.setState('disconnected')
    host.setState('connected')
    expect(host.opened()).toBe(1)
    feed.subscribe(() => {})
    expect(host.opened()).toBe(2)
  })
})
