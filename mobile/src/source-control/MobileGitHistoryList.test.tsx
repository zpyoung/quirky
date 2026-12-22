import { act, createElement, type ReactElement } from 'react'
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/bridge-host-test-fakes'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { MobileGitHistoryList } from './MobileGitHistoryList'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    FlatList: ({
      data,
      renderItem
    }: {
      data: { id: string }[]
      renderItem: (info: { item: { id: string } }) => ReactElement
    }) =>
      createElement(
        'FlatList',
        null,
        data.map((item) => createElement('Row', { key: item.id }, renderItem({ item })))
      )
  })
)
vi.mock('../platform/clipboard', () => ({ useClipboardWriter: () => ({ writeText: vi.fn() }) }))
const transport = vi.hoisted(
  (): { forceReconnect: ((hostId: string) => Promise<void>) | null } => ({
    forceReconnect: () => Promise.resolve()
  })
)
vi.mock('../transport/host-client-hooks', () => ({
  useForceReconnect: () => transport.forceReconnect
}))

// Captured at module scope: the list renders rows against Date.now() a few ms later,
// so a 3h offset stays inside the '3h' relative-time bucket.
const RENDER_NOW = Date.now()

function historyResponse(subject: string): RpcResponse {
  const commit = {
    id: 'commit-1',
    displayId: 'c0mm1t1',
    subject,
    author: 'Ada',
    parentIds: [],
    timestamp: RENDER_NOW - 3 * 3_600_000
  }
  return rpcOk({ items: [commit] })
}

const compareResponse = rpcOk({ entries: [{ path: 'src/app.ts', added: 3, removed: 1 }] })

/** History always answers; each commit-files read takes the next answer. */
function expandableClient(...compares: (() => RpcResponse)[]) {
  return rpcTestClient((method) => {
    if (method === 'git.history') {
      return historyResponse('expandable')
    }
    const next = compares.length > 1 ? compares.shift() : compares[0]
    return next!()
  })
}

describe('MobileGitHistoryList', () => {
  let renderer: ReactTestRenderer

  function listElement(client: RpcClient | null, connState: ConnectionState, worktreeId = 'wt-1') {
    return createElement(MobileGitHistoryList, {
      client,
      connState,
      worktreeId,
      hostId: 'host-1',
      bottomInset: 0
    })
  }

  async function render(client: RpcClient | null, connState: ConnectionState): Promise<void> {
    renderer = await mountTreeAsync(listElement(client, connState))
  }

  async function update(
    client: RpcClient | null,
    connState: ConnectionState,
    worktreeId?: string
  ): Promise<void> {
    await act(async () => renderer.update(listElement(client, connState, worktreeId)))
  }

  function tree(): string {
    return JSON.stringify(renderer.toJSON())
  }

  function pressables(where: (node: ReactTestInstance) => boolean = () => true) {
    return renderer.root.findAll((node) => String(node.type) === 'Pressable' && where(node))
  }

  async function press(node: ReactTestInstance | undefined): Promise<void> {
    await act(async () => node?.props.onPress())
  }

  it('keeps loaded commits visible across a disconnect and its reconnect refetch', async () => {
    const refetch = deferredPromise<RpcResponse>()
    const replies = [historyResponse('first load'), refetch.promise]
    const client = rpcTestClient(() => replies.shift()!)

    await render(client, 'connected')
    expect(tree()).toContain('first load')
    // Rows format the epoch-ms timestamp; seconds scaling would render 'just now'.
    expect(tree()).toContain('3h')

    await update(client, 'reconnecting')
    expect(tree()).toContain('first load')

    // The refetch is in flight: old rows must stay up instead of flashing empty.
    await update(client, 'connected')
    expect(tree()).toContain('first load')

    await act(async () => refetch.resolve(historyResponse('after reconnect')))
    expect(tree()).toContain('after reconnect')
    expect(client.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('wipes commits when the worktree identity changes', async () => {
    const replies = [historyResponse('worktree one'), new Promise<RpcResponse>(() => {})]
    const client = rpcTestClient(() => replies.shift()!)

    await render(client, 'connected')
    expect(tree()).toContain('worktree one')

    await update(client, 'connected', 'wt-2')
    expect(tree()).not.toContain('worktree one')
  })

  it('refetches the expanded commit files after a reconnect instead of caching the outage answer', async () => {
    const client = expandableClient(() => compareResponse)

    await render(client, 'connected')
    await update(client, 'disconnected')

    await press(pressables((node) => node.props.onPress !== undefined)[0])
    // Offline expand cannot request anything, so nothing is cached as "no file changes".
    expect(tree()).toContain('Waiting for desktop...')
    expect(client.sendRequest).toHaveBeenCalledTimes(1)

    await update(client, 'connected')
    expect(client.sendRequest).toHaveBeenCalledWith('git.commitCompare', {
      worktree: 'id:wt-1',
      commitId: 'commit-1'
    })
    expect(tree()).toContain('src/app.ts')
  })

  it.each<[string, () => RpcResponse]>([
    ['refusal', () => rpcFail('Unable to read commit', 'runtime_error')],
    [
      'transport',
      () => {
        throw new Error('Connection lost')
      }
    ],
    ['malformed', () => rpcOk({})]
  ])(
    'shows a retryable %s instead of claiming the commit has no changes',
    async (_failure, failed) => {
      await render(
        expandableClient(failed, () => compareResponse),
        'connected'
      )
      await press(pressables()[0])
      expect(tree()).not.toContain('No file changes')
      expect(tree()).not.toContain('ActivityIndicator')
      const retry = pressables((node) => node.props.accessibilityLabel === 'Retry commit files')[0]
      expect(retry).toBeDefined()
      await press(retry)
      expect(tree()).toContain('src/app.ts')
      expect(tree()).not.toContain('Retry commit files')
    }
  )

  it('keeps previously loaded files when their reconnect refresh is refused', async () => {
    const client = expandableClient(
      () => compareResponse,
      () => rpcFail('Commit refresh failed', 'runtime_error')
    )
    await render(client, 'connected')
    await press(pressables()[0])
    await update(client, 'reconnecting')
    await update(client, 'connected')
    expect(tree()).toContain('src/app.ts')
    expect(tree()).toContain('Commit refresh failed')
    expect(tree()).not.toContain('No file changes')
  })

  describe('Retry while the host is unreachable', () => {
    const retryControls = () => pressables((node) => node.props.accessibilityLabel === 'Retry')

    afterEach(() => {
      transport.forceReconnect = () => Promise.resolve()
    })

    it('is absent on the page, where nothing can re-dial', async () => {
      transport.forceReconnect = null
      await render(null, 'reconnecting')
      expect(tree()).toContain('Waiting for desktop...')
      expect(retryControls()).toHaveLength(0)
    })

    it('still renders natively and re-dials this host', async () => {
      const forceReconnect = vi.fn(() => Promise.resolve())
      transport.forceReconnect = forceReconnect
      await render(null, 'reconnecting')
      await press(retryControls()[0])
      expect(forceReconnect.mock.calls).toEqual([['host-1']])
    })

    it('loads again when the shell reconnects, which is what the missing Retry relies on', async () => {
      transport.forceReconnect = null
      await render(null, 'reconnecting')
      expect(retryControls()).toHaveLength(0)
      const client = createFakeRpcClient()
      await update(client, 'connected')
      expect(client.requests.map((request) => request.method)).toEqual(['git.history'])
    })
  })
})
