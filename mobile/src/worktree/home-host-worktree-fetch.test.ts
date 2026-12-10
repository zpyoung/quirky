import { describe, expect, it } from 'vitest'
import { createHostConnectRefetchGate } from '../transport/host-connect-refetch-gate'
import type { RpcClient } from '../transport/rpc-client'
import {
  createStableLogicalRpcClient,
  LogicalClientCutoverError
} from '../transport/stable-logical-rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { fetchHomeHostWorktreeInfo } from './home-host-worktree-fetch'
import type { HostWorktreeInfo } from './home-worktree-info'

type FakeSession = {
  client: RpcClient
  calls: number
  settle: (response: RpcResponse | Error) => void
}

function fakeSession(): FakeSession {
  const pending: Array<(response: RpcResponse | Error) => void> = []
  const fake: FakeSession = {
    calls: 0,
    settle(response: RpcResponse | Error) {
      const next = pending.shift()
      next?.(response)
    },
    client: {
      sendRequest: () => {
        fake.calls += 1
        return new Promise<RpcResponse>((resolve, reject) => {
          pending.push((response) =>
            response instanceof Error ? reject(response) : resolve(response)
          )
        })
      },
      subscribe: () => () => {},
      updateTerminalSubscriptionViewport: () => {},
      getState: (): ConnectionState => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => null,
      onStateChange: () => () => {},
      notifyForeground: () => {},
      close: () => {
        for (const settle of pending.splice(0)) {
          settle(new Error('Client closed'))
        }
      }
    }
  }
  return fake
}

// Drains the promise chain so a retry queued in a .catch has reached the transport.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function catalogResponse(count: number, active: number): RpcResponse {
  const worktrees = Array.from({ length: count }, (_, index) => ({
    worktreeId: `wt-${index}`,
    repo: 'quirky',
    branch: `branch-${index}`,
    displayName: `Workspace ${index}`,
    liveTerminalCount: 0,
    status: index < active ? ('working' as const) : ('inactive' as const)
  }))
  return { ok: true, result: { worktrees } } as RpcResponse
}

function infoStore() {
  let state: Record<string, HostWorktreeInfo> = {}
  return {
    get current() {
      return state
    },
    setInfo(updater: (prev: Record<string, HostWorktreeInfo>) => Record<string, HostWorktreeInfo>) {
      state = updater(state)
    }
  }
}

const notDisposed = () => false

describe('fetchHomeHostWorktreeInfo', () => {
  it('keeps the last proven counts when the in-flight read rejects', async () => {
    const store = infoStore()
    const host = fakeSession()

    const loaded = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle(catalogResponse(12, 2))
    await loaded

    const failed = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle(new Error('socket closed mid-request'))
    await failed

    expect(store.current['host-1']).toEqual({
      hostId: 'host-1',
      totalWorktrees: 12,
      activeCount: 2,
      unreadCount: 0,
      lastActiveWorktree: expect.objectContaining({ worktreeId: 'wt-0' }),
      catalogUnavailable: true,
      staleCounts: true,
      // Age-stamped so the card can stop calling day-old counts "last known".
      countsProvenAt: expect.any(Number)
    })
  })

  it('counts only the rows the list shows, with its activity rule', async () => {
    const store = infoStore()
    const host = fakeSession()
    const row = { repo: 'quirky', branch: 'b', displayName: 'w', liveTerminalCount: 0 }
    const worktrees = [
      { ...row, worktreeId: 'archived', isArchived: true, status: 'working', unread: true },
      {
        ...row,
        worktreeId: 'tab-only',
        status: 'inactive',
        hasHostSidebarActivity: true,
        unread: true
      },
      { ...row, worktreeId: 'idle', status: 'inactive', hasHostSidebarActivity: false }
    ]

    const response: RpcResponse = { id: 'catalog', ok: true, result: { worktrees } }
    const loaded = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle(response)
    await loaded

    expect(store.current['host-1']).toMatchObject({
      totalWorktrees: 2,
      activeCount: 1,
      unreadCount: 1
    })
  })

  it('stamps when the host proved the counts', async () => {
    const store = infoStore()
    const host = fakeSession()
    const before = Date.now()

    const loaded = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle(catalogResponse(3, 1))
    await loaded

    const provenAt = store.current['host-1'].countsProvenAt
    expect(provenAt).toBeGreaterThanOrEqual(before)
    expect(provenAt).toBeLessThanOrEqual(Date.now())
  })

  it('marks a host whose catalog never loaded as unavailable, not empty', async () => {
    const store = infoStore()
    const host = fakeSession()

    const failed = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle({ ok: false, error: { code: 'internal' } } as RpcResponse)
    await failed

    expect(store.current['host-1']).toMatchObject({
      totalWorktrees: 0,
      catalogUnavailable: true
    })
    expect(store.current['host-1'].staleCounts).toBeUndefined()
  })

  it('re-reads the catalog on reconnect and clears the stale flag', async () => {
    const store = infoStore()
    const host = fakeSession()
    const gate = createHostConnectRefetchGate()

    const connect = async (response: RpcResponse | Error) => {
      if (!gate.observe('connected')) {
        return
      }
      const done = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
      host.settle(response)
      await done
    }

    await connect(catalogResponse(12, 2))
    // Socket dies mid-poll: counts survive, flagged stale.
    const dropped = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle(new Error('socket closed mid-request'))
    await dropped
    gate.observe('reconnecting')
    expect(store.current['host-1'].staleCounts).toBe(true)

    await connect(catalogResponse(13, 3))

    expect(store.current['host-1']).toMatchObject({
      totalWorktrees: 13,
      activeCount: 3
    })
    expect(store.current['host-1'].staleCounts).toBeUndefined()
    expect(store.current['host-1'].catalogUnavailable).toBeUndefined()
    // Two connects + the dropped poll: the gate must not re-read while the link holds.
    expect(host.calls).toBe(3)
    await connect(catalogResponse(13, 3))
    expect(host.calls).toBe(3)
  })

  it('re-reads through a path cutover, which never leaves connected', async () => {
    const store = infoStore()
    const previous = fakeSession()
    const direct = fakeSession()
    const logical = createStableLogicalRpcClient(previous.client, 'tailscale')
    const gate = createHostConnectRefetchGate()
    const gateFires: ConnectionState[] = []
    logical.onStateChange((state) => {
      if (gate.observe(state)) {
        gateFires.push(state)
      }
    })
    gate.observe(logical.getState())

    const loaded = fetchHomeHostWorktreeInfo(logical, 'host-1', store.setInfo, notDisposed)
    previous.settle(catalogResponse(12, 2))
    await loaded

    // A cutover migrates while a refresh is on the wire.
    const interrupted = fetchHomeHostWorktreeInfo(logical, 'host-1', store.setInfo, notDisposed)
    await logical.migrateTo(direct.client, 'lan')
    await flush()

    expect(direct.calls).toBe(1)
    direct.settle(catalogResponse(13, 3))
    await interrupted

    // The gate can't cover this: migrateTo republishes 'connected' from 'connected'.
    expect(gateFires).toEqual([])
    expect(store.current['host-1']).toMatchObject({ totalWorktrees: 13, activeCount: 3 })
    expect(store.current['host-1'].staleCounts).toBeUndefined()
    expect(store.current['host-1'].catalogUnavailable).toBeUndefined()
  })

  it('gives up on a host that keeps cutting over so the card still reports the failure', async () => {
    const store = infoStore()
    const host = fakeSession()

    const loaded = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle(catalogResponse(12, 2))
    await loaded

    const cutoverStorm = fetchHomeHostWorktreeInfo(
      host.client,
      'host-1',
      store.setInfo,
      notDisposed
    )
    for (let attempt = 0; attempt < 6; attempt += 1) {
      host.settle(new LogicalClientCutoverError())
      await flush()
    }
    await cutoverStorm

    // 1 original + CUTOVER_RETRY_LIMIT retries, then the failure is surfaced.
    expect(host.calls).toBe(4)
    expect(store.current['host-1'].staleCounts).toBe(true)
  })

  it('answers concurrent refreshes with one trailing read', async () => {
    const store = infoStore()
    const host = fakeSession()
    const refresh = () =>
      fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    const first = refresh()
    const second = refresh()
    const third = refresh()
    host.settle(catalogResponse(12, 2))
    await first
    host.settle(catalogResponse(13, 3))
    await Promise.all([second, third])

    expect(host.calls).toBe(2)
    expect(store.current['host-1']).toMatchObject({ totalWorktrees: 13, activeCount: 3 })
  })

  it('recovers an invalid delta with a full catalog read', async () => {
    const store = infoStore()
    const host = fakeSession()
    const first = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle({ id: 'frame-1', ok: true, result: { snapshotId: 'base', worktrees: [] } })
    await first

    const next = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, notDisposed)
    host.settle({
      id: 'frame-2',
      ok: true,
      result: { snapshotId: 'next', baseSnapshotId: 'base', rowsFromBase: [0] }
    })
    await flush()
    expect(host.calls).toBe(3)
    host.settle(catalogResponse(3, 1))
    await next

    expect(store.current['host-1']).toMatchObject({ totalWorktrees: 3, activeCount: 1 })
  })

  it('ignores a response that lands after the screen is disposed', async () => {
    const store = infoStore()
    const host = fakeSession()

    const done = fetchHomeHostWorktreeInfo(host.client, 'host-1', store.setInfo, () => true)
    host.settle(new Error('socket closed mid-request'))
    await done

    expect(store.current['host-1']).toBeUndefined()
  })
})
