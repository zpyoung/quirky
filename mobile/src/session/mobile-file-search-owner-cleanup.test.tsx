import { createElement, StrictMode, type ReactNode } from 'react'
import { act } from 'react-test-renderer'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTree } from '../test-support/mounted-react'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { MobileNativeChatComposer } from './MobileNativeChatComposer'
import { useMobileNativeChatFileSearch } from './use-mobile-native-chat-file-search'

vi.mock('../components/BottomDrawer', async () => {
  const React = await import('react')
  return {
    BottomDrawer: ({ visible, children }: { visible: boolean; children?: ReactNode }) =>
      visible ? React.createElement('BottomDrawer', { visible }, children) : null
  }
})

type Reply = Awaited<ReturnType<RpcClient['sendRequest']>>
const missing: Reply = rpcFail('legacy host', 'method_not_found')
const inventory: Reply = rpcOk({ files: [{ relativePath: 'src/apple.ts' }] })
const listCall = ['files.list', { worktree: 'id:folder:remote' }]
const searchCall = [
  'files.searchPaths',
  {
    worktree: 'id:folder:remote',
    query: 'apple',
    limit: 16
  }
]
function mount(sendRequest: RpcClient['sendRequest'], strict = false, getGeneration = () => 1) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The actual hook only reads these two RPC members at the fake transport boundary.
  const client = { sendRequest, getGeneration } as RpcClient
  let search: ReturnType<typeof useMobileNativeChatFileSearch> | undefined
  function Route({ showChat }: { showChat: boolean }) {
    search = useMobileNativeChatFileSearch({ client, worktreeId: 'folder:remote' })
    return showChat
      ? createElement(MobileNativeChatComposer, {
          value: '@apple',
          onChangeText: vi.fn(),
          onSend: async () => false,
          sendSurfaceId: 'remote-chat',
          getSendCompletionGeneration: () => 0,
          getComposerEditGeneration: () => 0,
          filePaths: search.nativeChatFilePaths,
          onNeedFiles: search.loadNativeChatFiles
        })
      : null
  }
  const element = (showChat: boolean) =>
    strict
      ? createElement(StrictMode, null, createElement(Route, { showChat }))
      : createElement(Route, { showChat })
  const view = mountTree(element(false))
  return {
    query: () =>
      act(() => {
        search?.loadNativeChatFiles('apple')
      }),
    showChat: () =>
      act(() => {
        view.update(element(true))
      }),
    triggerComposer: () =>
      act(() => {
        view.root
          .find((node) => typeof node.props.onSelectionChange === 'function')
          .props.onSelectionChange({ nativeEvent: { selection: { end: 6 } } })
      }),
    hideChat: () =>
      act(() => {
        view.update(element(false))
      }),
    paths: () => search?.nativeChatFilePaths,
    dispose: () =>
      act(() => {
        view.unmount()
      })
  }
}
const pendingReply = () => deferredPromise<Reply>()
async function debounce(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120)
  })
}
async function settle(pending: ReturnType<typeof pendingReply>, reply = missing): Promise<void> {
  await act(async () => {
    pending.resolve(reply)
    await pending.promise
  })
}
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

it.each([false, true])(
  'a disposed actual composer owner admits no new inventory; StrictMode=%s',
  async (strict) => {
    const search = pendingReply()
    const send = vi.fn<RpcClient['sendRequest']>((method) =>
      method === 'files.searchPaths' ? search.promise : Promise.resolve(inventory)
    )
    const view = mount(send, strict)
    view.showChat()
    view.triggerComposer()
    await debounce()
    expect(send.mock.calls).toEqual([searchCall])
    view.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await settle(search)
    expect(send.mock.calls.filter(([method]) => method === 'files.searchPaths')).toHaveLength(1)
    expect(send.mock.calls.filter(([method]) => method === 'files.list')).toHaveLength(0)
  }
)

it.each([false, true])(
  'removing only the composer retains live fallback and cache; StrictMode=%s',
  async (strict) => {
    const search = pendingReply()
    const send = vi.fn<RpcClient['sendRequest']>((method) =>
      method === 'files.searchPaths' ? search.promise : Promise.resolve(inventory)
    )
    const view = mount(send, strict)
    view.showChat()
    view.triggerComposer()
    await debounce()
    expect(send.mock.calls).toEqual([searchCall])
    view.hideChat()
    await settle(search)
    expect(send.mock.calls).toEqual([searchCall, listCall])
    expect(view.paths()).toEqual(['src/apple.ts'])
    view.showChat()
    view.triggerComposer()
    await debounce()
    expect(view.paths()).toEqual(['src/apple.ts'])
    expect(send).toHaveBeenCalledTimes(2)
    view.dispose()
  }
)

it('64 retired actual hooks do not start 64 whole-workspace reads', async () => {
  const pending = Array.from({ length: 64 }, pendingReply)
  let index = 0
  const send = vi.fn<RpcClient['sendRequest']>((method) =>
    method === 'files.searchPaths' ? pending[index++]!.promise : Promise.resolve(inventory)
  )
  for (let owner = 0; owner < pending.length; owner++) {
    const view = mount(send)
    view.query()
    await debounce()
    view.dispose()
  }
  expect(send.mock.calls).toEqual(pending.map(() => searchCall))
  expect(vi.getTimerCount()).toBe(0)
  await act(async () => {
    pending.forEach((reply) => reply.resolve(missing))
    await Promise.all(pending.map((reply) => reply.promise))
  })
  expect(send.mock.calls.filter(([method]) => method === 'files.list')).toHaveLength(0)
})

it.each([false, true])(
  'a same-client successor owns its live fallback; StrictMode=%s',
  async (strict) => {
    const retiredSearch = pendingReply()
    let searches = 0
    const send = vi.fn<RpcClient['sendRequest']>((method) =>
      method === 'files.searchPaths'
        ? ++searches === 1
          ? retiredSearch.promise
          : Promise.resolve(missing)
        : Promise.resolve(inventory)
    )
    const retired = mount(send, strict)
    retired.query()
    await debounce()
    retired.dispose()
    const successor = mount(send, strict)
    successor.query()
    await debounce()
    expect(successor.paths()).toEqual(['src/apple.ts'])
    expect(send.mock.calls).toEqual([searchCall, searchCall, listCall])
    await settle(retiredSearch)
    expect(successor.paths()).toEqual(['src/apple.ts'])
    expect(send.mock.calls.filter(([method]) => method === 'files.list')).toHaveLength(1)
    successor.dispose()
  }
)

it('reentrant disposal after fallback entry preserves the admitted inventory', async () => {
  const search = pendingReply()
  let disposal: (() => void) | undefined
  const send = vi.fn<RpcClient['sendRequest']>((method) =>
    method === 'files.searchPaths' ? search.promise : Promise.resolve(inventory)
  )
  const view = mount(send, false, () => {
    disposal?.()
    return 1
  })
  view.query()
  await debounce()
  expect(send.mock.calls).toEqual([searchCall])
  disposal = view.dispose
  await settle(search)
  expect(send.mock.calls).toEqual([searchCall, listCall])
})

it('already admitted inventory still settles after full owner disposal', async () => {
  const list = pendingReply()
  const send = vi.fn<RpcClient['sendRequest']>((method) =>
    method === 'files.searchPaths' ? Promise.resolve(missing) : list.promise
  )
  const view = mount(send)
  view.query()
  await debounce()
  expect(send.mock.calls).toEqual([searchCall, listCall])
  view.dispose()
  await settle(list, inventory)
  expect(send.mock.calls).toEqual([searchCall, listCall])
  expect(vi.getTimerCount()).toBe(0)
})
