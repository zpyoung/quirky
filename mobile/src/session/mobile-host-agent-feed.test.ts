import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { forgetMobileHostAgents, mobilePluginAgentName } from './mobile-host-agent-directory'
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

function fakeHost() {
  let frame: (value: unknown) => void = () => {}
  let state: (value: ConnectionState) => void = () => {}
  let name = 'Pi-Bolt'
  const sendRequest = vi.fn(async () => ({
    ok: true,
    result: { agents: [pluginAgentRow(AGENT, { displayName: name })] }
  }))
  const subscribe = vi.fn((_method: string, _params: unknown, listener: typeof frame) => {
    frame = listener
    return () => {}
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
    rename: (next: string) => {
      name = next
    },
    push: (rosterRevision: number, agents: unknown[] = []) =>
      frame({ type: 'availability', agents, rosterRevision }),
    setState: (next: ConnectionState) => state(next)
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
    feed.subscribe(() => {})
    host.push(1)
    await vi.advanceTimersByTimeAsync(0)
    return { host, feed }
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

  it('drops its retry when a newer read starts', async () => {
    const { host } = await openWithFailingReads(1)
    host.push(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.sendRequest).toHaveBeenCalledTimes(2)
  })
})
