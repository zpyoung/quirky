import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import { useMobileNativeChatFileSearch } from './use-mobile-native-chat-file-search'
import * as autocomplete from './mobile-native-chat-autocomplete'

function found(files: string[]) {
  return rpcOk({ files: files.map((relativePath) => ({ relativePath })) })
}

const UNKNOWN_METHOD = rpcFail('Unknown method', 'method_not_found')

/** The hook reaches only the two members each case supplies, so the rest of the client is a fake. */
type FileSearchClientParts = { sendRequest: unknown; getGeneration?: () => number }

function fakeClient(parts: FileSearchClientParts): RpcClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The hook calls `sendRequest` and `getGeneration` and nothing else on the client; every other member is unreachable from it.
  return parts as RpcClient
}

describe('useMobileNativeChatFileSearch', () => {
  let hook: MountedHook<void, ReturnType<typeof useMobileNativeChatFileSearch>>

  async function mount(client: RpcClient): Promise<void> {
    hook = await mountHookAsync<void, ReturnType<typeof useMobileNativeChatFileSearch>>(
      () => useMobileNativeChatFileSearch({ client, worktreeId: 'wt-1' }),
      undefined
    )
  }
  const load = (query: string) => act(() => hook.current.loadNativeChatFiles(query))
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  const search = async (query: string) => {
    load(query)
    await advance(120)
  }
  const paths = () => hook.current.nativeChatFilePaths

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('coalesces rapid queries and retains only the bounded host result', async () => {
    const sendRequest = vi.fn().mockResolvedValue(found(['src/app.ts', 'src/app.test.ts']))
    await mount(fakeClient({ sendRequest }))

    act(() => {
      hook.current.loadNativeChatFiles('a')
      hook.current.loadNativeChatFiles('app')
    })
    await advance(119)
    expect(sendRequest).not.toHaveBeenCalled()

    await advance(1)
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest).toHaveBeenCalledWith('files.searchPaths', {
      worktree: 'id:wt-1',
      query: 'app',
      limit: 16
    })
    expect(paths()).toEqual(['src/app.ts', 'src/app.test.ts'])
  })

  it('loads the legacy inventory once when an older host lacks searchPaths', async () => {
    const sendRequest = vi.fn(async (method: string) =>
      method === 'files.searchPaths' ? UNKNOWN_METHOD : found(['src/apple.ts', 'docs/readme.md'])
    )
    await mount(fakeClient({ sendRequest }))

    await search('apple')
    expect(paths()).toEqual(['src/apple.ts'])

    await search('readme')
    expect(paths()).toEqual(['docs/readme.md'])
    expect(sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'files.searchPaths',
      'files.list'
    ])
  })

  it('cancels an in-flight query on a cache hit so a stale result cannot clobber it', async () => {
    const sendRequest = vi.fn(async (_method: string, params: { query: string }) =>
      found(params.query === 'app' ? ['src/app.ts'] : ['src/beta.ts'])
    )
    await mount(fakeClient({ sendRequest }))

    await search('app')
    expect(paths()).toEqual(['src/app.ts'])

    // Schedule 'beta' (debounced, unresolved), then hit the cache for 'app'.
    act(() => {
      hook.current.loadNativeChatFiles('beta')
      hook.current.loadNativeChatFiles('app')
    })
    expect(paths()).toEqual(['src/app.ts'])

    await advance(120)
    expect(paths()).toEqual(['src/app.ts'])
    expect(
      sendRequest.mock.calls.filter(([, params]) => (params as { query: string }).query === 'beta')
    ).toHaveLength(0)
  })

  it('reloads the legacy inventory when the logical authority epoch advances', async () => {
    let generation = 1
    const inventories = [['src/apple.ts', 'docs/readme.md'], ['docs/guide.md']]
    const sendRequest = vi.fn(async (method: string) =>
      method === 'files.searchPaths' ? UNKNOWN_METHOD : found(inventories.shift() ?? [])
    )
    await mount(fakeClient({ sendRequest, getGeneration: () => generation }))
    const listCalls = (): number =>
      sendRequest.mock.calls.filter(([method]) => method === 'files.list').length

    await search('apple')
    expect(paths()).toEqual(['src/apple.ts'])
    expect(listCalls()).toBe(1)

    // Control: a fresh query under the same epoch is answered from the inventory already held.
    await search('readme')
    expect(listCalls()).toBe(1)

    // Same client and workspace, so only the epoch can retire the old authority's inventory.
    generation = 2
    await search('guide')
    expect(listCalls()).toBe(2)
    expect(paths()).toEqual(['docs/guide.md'])
  })

  it('coalesces overlapping legacy inventory requests on a slow host', async () => {
    const list = deferredPromise<Awaited<ReturnType<RpcClient['sendRequest']>>>()
    const sendRequest = vi.fn((method: string) =>
      method === 'files.searchPaths' ? Promise.resolve(UNKNOWN_METHOD) : list.promise
    )
    const rank = vi.spyOn(autocomplete, 'rankSuggestions')
    await mount(fakeClient({ sendRequest }))

    for (const query of ['apple', 'app', 'docs', 'readme']) {
      await search(query)
    }
    expect(sendRequest.mock.calls.filter(([method]) => method === 'files.list')).toHaveLength(1)

    await act(async () => {
      list.resolve(found(['src/apple.ts', 'docs/readme.md']))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(paths()).toEqual(['docs/readme.md'])
    expect(rank).toHaveBeenCalledTimes(1)
  })

  it('evicts the oldest queries even when the empty query is the oldest entry', async () => {
    const sendRequest = vi.fn(async (_method: string, params: { query: string }) =>
      found([`${params.query || 'empty'}.ts`])
    )
    await mount(fakeClient({ sendRequest }))

    for (const query of ['', ...Array.from({ length: 21 }, (_, index) => `file-${index}`)]) {
      await search(query)
    }
    await search('file-0')
    await search('')
    const queries = sendRequest.mock.calls.map(([, params]) => params.query)
    expect(queries.filter((query) => query === 'file-0')).toHaveLength(2)
    expect(queries.filter((query) => query === '')).toHaveLength(2)
    expect(paths()).toEqual(['empty.ts'])
  })
})
