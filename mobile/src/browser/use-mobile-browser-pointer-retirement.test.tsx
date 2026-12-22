import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTree } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { useMobileBrowserCommands } from './use-mobile-browser-commands'
import { useMobileBrowserRequest } from './use-mobile-browser-request'

const accepted = rpcOk({})
const refused = rpcFail('Unknown method', 'unknown-method')
type Commands = ReturnType<typeof useMobileBrowserCommands>
function mount(client: RpcClient) {
  let commands: Commands | null = null
  const errors: (string | null)[] = []
  function Screen({ currentClient }: { currentClient: RpcClient }) {
    const { pageParams, sendBrowserRequest } = useMobileBrowserRequest({
      busyRef: { current: false },
      client: currentClient,
      pageId: 'page',
      setBusy: () => {},
      setError: () => {},
      worktreeId: 'workspace'
    })
    commands = useMobileBrowserCommands({
      client: currentClient,
      pageParams,
      sendBrowserRequest,
      frameMetadataRef: { current: null },
      keyboardValue: '',
      layoutRef: { current: null },
      onToast: () => {},
      pointerModifiers: [],
      isInputBlocked: () => false,
      setDialog: () => {},
      setError: (value) => {
        if (typeof value !== 'function') {
          errors.push(value)
        }
      },
      setKeyboardValue: () => {},
      setPointerModifiers: () => {},
      zoomRef: { current: { scale: 1, offsetX: 0, offsetY: 0 } }
    })
    return null
  }
  const renderer = mountTree(createElement(Screen, { currentClient: client }))
  return {
    get commands(): Commands {
      if (!commands) {
        throw new Error('not mounted')
      }
      return commands
    },
    errors,
    unmount: () => act(() => renderer.unmount()),
    replace: (currentClient: RpcClient) =>
      act(() => renderer.update(createElement(Screen, { currentClient })))
  }
}

/** A client that answers each method from `answers`, and accepts the rest. */
function recordingClient(answers: Record<string, RpcResponse | Promise<RpcResponse>> = {}) {
  const client = rpcTestClient((method) => answers[method] ?? accepted)
  return {
    client,
    calls: () => client.sendRequest.mock.calls.map(([method]) => method),
    requests: () => client.sendRequest.mock.calls.map(([method, params]) => ({ method, params }))
  }
}

async function settleWith(
  held: { resolve: (value: RpcResponse) => void },
  pending: Promise<unknown>,
  reply: RpcResponse = accepted
) {
  await act(async () => {
    held.resolve(reply)
    await pending
  })
}

const move = (x: number, y: number) => ({
  method: 'browser.mouseMove',
  params: { worktree: 'id:workspace', page: 'page', x, y }
})
const wheel = (dy: number) => ({
  method: 'browser.mouseWheel',
  params: { worktree: 'id:workspace', page: 'page', dx: 0, dy }
})

describe('browser pointer commands after owner retirement', () => {
  it.each([8, 80])('does not drain scroll work for %i departed panes', async (owners) => {
    const held = deferredPromise<RpcResponse>()
    const departed = recordingClient({ 'browser.mouseMove': held.promise })
    for (let index = 0; index < owners; index++) {
      const screen = mount(departed.client)
      screen.commands.sendWheel({ x: 10, y: 20 }, 0, 10, index)
      screen.commands.sendWheel({ x: 10, y: 25 }, 0, 20, index)
      screen.unmount()
    }
    expect(departed.calls()).toEqual(Array.from({ length: owners }, () => 'browser.mouseMove'))
    await settleWith(held, held.promise)
    expect(departed.calls()).toHaveLength(owners)

    const next = recordingClient()
    const live = mount(next.client)
    await act(async () => {
      live.commands.sendWheel({ x: 5, y: 6 }, 0, 30, 1)
    })
    expect(next.requests()).toEqual([move(5, 6), wheel(-30)])
    expect(live.errors).toEqual([null])
  })

  it('does not replay a late refused click after leaving the pane', async () => {
    const click = deferredPromise<RpcResponse>()
    const { client, calls } = recordingClient({ 'browser.mouseClick': click.promise })
    const screen = mount(client)
    const pending = screen.commands.sendPointerClick({ x: 10, y: 20 }, 'left')
    screen.unmount()
    await settleWith(click, pending, refused)
    expect(calls()).toEqual(['browser.mouseClick'])
    expect(screen.errors).toEqual([])
  })

  it('releases an already admitted mouse down after leaving the pane', async () => {
    const down = deferredPromise<RpcResponse>()
    const { client, calls } = recordingClient({
      'browser.mouseClick': refused,
      'browser.mouseDown': down.promise
    })
    const screen = mount(client)
    let pending!: Promise<void>
    await act(async () => {
      pending = screen.commands.sendPointerClick({ x: 10, y: 20 }, 'left')
    })
    expect(calls()).toEqual(['browser.mouseClick', 'browser.mouseMove', 'browser.mouseDown'])
    screen.unmount()
    await settleWith(down, pending)
    expect(calls().at(-1)).toBe('browser.mouseUp')
    expect(screen.errors).toEqual([])
  })

  it('does not start a fallback press after its move outlives the pane', async () => {
    const held = deferredPromise<RpcResponse>()
    const { client, calls } = recordingClient({
      'browser.mouseClick': refused,
      'browser.mouseMove': held.promise
    })
    const screen = mount(client)
    let pending!: Promise<void>
    await act(async () => {
      pending = screen.commands.sendPointerClick({ x: 10, y: 20 }, 'left')
    })
    expect(calls()).toEqual(['browser.mouseClick', 'browser.mouseMove'])
    screen.unmount()
    await settleWith(held, pending)
    expect(calls()).toEqual(['browser.mouseClick', 'browser.mouseMove'])
  })

  it('lets a replacement client scroll without an old callback draining its queue', async () => {
    const oldMove = deferredPromise<RpcResponse>()
    const old = recordingClient({ 'browser.mouseMove': oldMove.promise })
    const screen = mount(old.client)
    screen.commands.sendWheel({ x: 1, y: 2 }, 0, 3, 1)
    const nextMove = deferredPromise<RpcResponse>()
    let held = false
    const next = rpcTestClient((method) => {
      if (method === 'browser.mouseMove' && !held) {
        held = true
        return nextMove.promise
      }
      return accepted
    })
    const requests = () =>
      next.sendRequest.mock.calls.map(([method, params]) => ({ method, params }))
    screen.replace(next)
    screen.commands.sendWheel({ x: 4, y: 5 }, 0, 6, 2)
    screen.commands.sendWheel({ x: 7, y: 8 }, 0, 9, 2)
    screen.commands.sendWheel({ x: 7, y: 8 }, 0, 12, 2)
    expect(requests().map(({ method }) => method)).toEqual(['browser.mouseMove'])
    await settleWith(oldMove, oldMove.promise)
    expect(old.calls()).toEqual(['browser.mouseMove'])
    expect(requests()).toHaveLength(1)
    await settleWith(nextMove, nextMove.promise)
    expect(requests()).toEqual([move(4, 5), wheel(-6), move(7, 8), wheel(-21)])
  })
})
