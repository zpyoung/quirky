import { describe, expect, it } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { createHostConnectRefetchGate } from '../transport/host-connect-refetch-gate'
import type { RpcClient } from '../transport/rpc-client'
import {
  createStableLogicalRpcClient,
  LogicalClientCutoverError
} from '../transport/stable-logical-rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { fetchHomeHostWorktreeInfo } from './home-host-worktree-fetch'
import type { HostWorktreeInfo } from './home-worktree-info'

/** A connected host whose catalog reads stay pending until the test settles them, oldest first. */
function fakeSession() {
  const pending: ReturnType<typeof deferredPromise<RpcResponse>>[] = []
  const client = rpcTestClient(() => {
    const request = deferredPromise<RpcResponse>()
    pending.push(request)
    return request.promise
  })
  client.close.mockImplementation(() => {
    for (const request of pending.splice(0)) {
      request.reject(new Error('Client closed'))
    }
  })
  return {
    client,
    get calls() {
      return client.sendRequest.mock.calls.length
    },
    settle(response: RpcResponse | Error) {
      const next = pending.shift()
      if (response instanceof Error) {
        next?.reject(response)
      } else {
        next?.resolve(response)
      }
    }
  }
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
    status: index < active ? 'working' : 'inactive'
  }))
  return rpcOk({ worktrees })
}

function homeHost(isDisposed = () => false) {
  let state: Record<string, HostWorktreeInfo> = {}
  const host = fakeSession()
  const fetch = (client: RpcClient = host.client) =>
    fetchHomeHostWorktreeInfo(
      client,
      'host-1',
      (updater) => {
        state = updater(state)
      },
      isDisposed
    )
  return {
    host,
    fetch,
    info: () => state['host-1'],
    async load(response: RpcResponse | Error) {
      const done = fetch()
      host.settle(response)
      await done
    }
  }
}

describe('fetchHomeHostWorktreeInfo', () => {
  it('keeps the last proven counts when the in-flight read rejects', async () => {
    const { load, info } = homeHost()
    await load(catalogResponse(12, 2))
    await load(new Error('socket closed mid-request'))

    expect(info()).toEqual({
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
    const { load, info } = homeHost()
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

    await load(rpcOk({ worktrees }))

    expect(info()).toMatchObject({ totalWorktrees: 2, activeCount: 1, unreadCount: 1 })
  })

  it('stamps when the host proved the counts', async () => {
    const { load, info } = homeHost()
    const before = Date.now()

    await load(catalogResponse(3, 1))

    expect(info().countsProvenAt).toBeGreaterThanOrEqual(before)
    expect(info().countsProvenAt).toBeLessThanOrEqual(Date.now())
  })

  it('marks a host whose catalog never loaded as unavailable, not empty', async () => {
    const { load, info } = homeHost()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failure with no message, as a host may send.
    await load({ ok: false, error: { code: 'internal' } } as RpcResponse)

    expect(info()).toMatchObject({ totalWorktrees: 0, catalogUnavailable: true })
    expect(info().staleCounts).toBeUndefined()
  })

  it('re-reads the catalog on reconnect and clears the stale flag', async () => {
    const { host, load, info } = homeHost()
    const gate = createHostConnectRefetchGate()
    const connect = async (response: RpcResponse) => {
      if (gate.observe('connected')) {
        await load(response)
      }
    }

    await connect(catalogResponse(12, 2))
    // Socket dies mid-poll: counts survive, flagged stale.
    await load(new Error('socket closed mid-request'))
    gate.observe('reconnecting')
    expect(info().staleCounts).toBe(true)

    await connect(catalogResponse(13, 3))

    expect(info()).toMatchObject({ totalWorktrees: 13, activeCount: 3 })
    expect(info().staleCounts).toBeUndefined()
    expect(info().catalogUnavailable).toBeUndefined()
    // Two connects + the dropped poll: the gate must not re-read while the link holds.
    expect(host.calls).toBe(3)
    await connect(catalogResponse(13, 3))
    expect(host.calls).toBe(3)
  })

  it('re-reads through a path cutover, which never leaves connected', async () => {
    const { host: previous, fetch, info } = homeHost()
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

    const loaded = fetch(logical)
    previous.settle(catalogResponse(12, 2))
    await loaded

    // A cutover migrates while a refresh is on the wire.
    const interrupted = fetch(logical)
    await logical.migrateTo(direct.client, 'lan')
    await flush()

    expect(direct.calls).toBe(1)
    direct.settle(catalogResponse(13, 3))
    await interrupted

    // The gate can't cover this: migrateTo republishes 'connected' from 'connected'.
    expect(gateFires).toEqual([])
    expect(info()).toMatchObject({ totalWorktrees: 13, activeCount: 3 })
    expect(info().staleCounts).toBeUndefined()
    expect(info().catalogUnavailable).toBeUndefined()
  })

  it('gives up on a host that keeps cutting over so the card still reports the failure', async () => {
    const { host, fetch, load, info } = homeHost()
    await load(catalogResponse(12, 2))

    const cutoverStorm = fetch()
    for (let attempt = 0; attempt < 6; attempt += 1) {
      host.settle(new LogicalClientCutoverError())
      await flush()
    }
    await cutoverStorm

    // 1 original + CUTOVER_RETRY_LIMIT retries, then the failure is surfaced.
    expect(host.calls).toBe(4)
    expect(info().staleCounts).toBe(true)
  })

  it('answers concurrent refreshes with one trailing read', async () => {
    const { host, fetch, info } = homeHost()
    const first = fetch()
    const second = fetch()
    const third = fetch()
    host.settle(catalogResponse(12, 2))
    await first
    host.settle(catalogResponse(13, 3))
    await Promise.all([second, third])

    expect(host.calls).toBe(2)
    expect(info()).toMatchObject({ totalWorktrees: 13, activeCount: 3 })
  })

  it('recovers an invalid delta with a full catalog read', async () => {
    const { host, fetch, load, info } = homeHost()
    await load(rpcOk({ snapshotId: 'base', worktrees: [] }))

    const next = fetch()
    host.settle(rpcOk({ snapshotId: 'next', baseSnapshotId: 'base', rowsFromBase: [0] }))
    await flush()
    expect(host.calls).toBe(3)
    host.settle(catalogResponse(3, 1))
    await next

    expect(info()).toMatchObject({ totalWorktrees: 3, activeCount: 1 })
  })

  it('ignores a response that lands after the screen is disposed', async () => {
    const { load, info } = homeHost(() => true)

    await load(new Error('socket closed mid-request'))

    expect(info()).toBeUndefined()
  })
})
