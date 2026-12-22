import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { useLiveWorktreeName } from './use-live-worktree-name'

vi.mock('expo-router', async () => {
  const React = await import('react')
  return {
    useFocusEffect(effect: () => void | (() => void)): void {
      React.useEffect(effect, [effect])
    }
  }
})

const SHOWN = rpcOk({ worktree: { id: 'repo-1::/worktree', displayName: 'Live name' } })

describe('useLiveWorktreeName request volume', () => {
  let eventListener: ((payload: unknown) => void) | null = null
  let answer: RpcResponse = SHOWN
  const unsubscribeStream = vi.fn()
  const client = rpcTestClient(() => answer)
  const { sendRequest, subscribe } = client

  type Args = { worktreeId: string; routeName?: string }
  const ROUTE: Args = { worktreeId: 'repo-1::/worktree', routeName: 'Route name' }

  const mount = (args: Args = ROUTE) =>
    mountHookAsync(
      ({ worktreeId, routeName }: Args) =>
        useLiveWorktreeName({ client, connState: 'connected', routeName, worktreeId }),
      args
    )

  async function emitEvent(payload: unknown): Promise<void> {
    await act(async () => {
      eventListener?.(payload)
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    eventListener = null
    answer = SHOWN
    sendRequest.mockClear()
    subscribe.mockReset().mockImplementation((_method, _params, listener) => {
      eventListener = listener
      return unsubscribeStream
    })
    unsubscribeStream.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('cuts thirty-second idle request volume from eleven calls to one', async () => {
    await mount()
    expect(subscribe).toHaveBeenCalledWith(
      'runtime.clientEvents.subscribe',
      null,
      expect.any(Function)
    )
    expect(sendRequest).toHaveBeenCalledTimes(1)

    await emitEvent({ type: 'ready', subscriptionId: 'runtime-events-1' })

    await advance(30_000)
    expect(sendRequest).toHaveBeenCalledTimes(1)

    await emitEvent({ type: 'worktreesChanged', repoId: 'repo-2' })
    expect(sendRequest).toHaveBeenCalledTimes(1)

    await emitEvent({ type: 'worktreesChanged', repoId: 'repo-1' })
    expect(sendRequest).toHaveBeenCalledTimes(2)

    await advance(30_000)
    expect(sendRequest).toHaveBeenCalledTimes(2)
  })

  it('keeps polling when an older runtime rejects the event stream', async () => {
    await mount()
    await emitEvent({ type: 'error', message: 'Unknown method' })

    await advance(9_000)

    expect(sendRequest).toHaveBeenCalledTimes(4)
  })

  it('retries a failed initial read even after the event stream is ready', async () => {
    sendRequest.mockRejectedValueOnce(new Error('transient'))
    await mount()
    await emitEvent({ type: 'ready', subscriptionId: 'runtime-events-1' })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(sendRequest).toHaveBeenCalledTimes(2)
  })

  it('refreshes once when a reconnected stream becomes ready again', async () => {
    await mount()
    await emitEvent({ type: 'ready', subscriptionId: 'runtime-events-1' })
    await emitEvent({ type: 'ready', subscriptionId: 'runtime-events-2' })

    expect(sendRequest).toHaveBeenCalledTimes(2)
  })

  it('unsubscribes when the screen loses focus', async () => {
    const hook = await mount()
    hook.unmount()

    expect(unsubscribeStream).toHaveBeenCalledTimes(1)
  })

  it('never calls worktree.show for the floating workspace sentinel', async () => {
    const hook = await mount({ worktreeId: 'global-floating-terminal' })
    await advance(30_000)

    expect(sendRequest).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
    expect(hook.current.name).toBe('Floating Workspace')
  })

  it('does not render stale names while switching through the floating route', async () => {
    const firstNameByWorktree = new Map<string, string>()
    const hook = await mountHookAsync<Args, void>(
      ({ worktreeId, routeName }) => {
        const { name } = useLiveWorktreeName({
          client,
          connState: 'connected',
          routeName,
          worktreeId
        })
        if (!firstNameByWorktree.has(worktreeId)) {
          firstNameByWorktree.set(worktreeId, name)
        }
      },
      { worktreeId: 'repo-1::/worktree', routeName: 'Previous workspace' }
    )
    await hook.rerenderAsync({ worktreeId: 'global-floating-terminal' })
    await hook.rerenderAsync({ worktreeId: 'repo-2::/worktree', routeName: 'Next workspace' })

    expect(firstNameByWorktree.get('global-floating-terminal')).toBe('Floating Workspace')
    expect(firstNameByWorktree.get('repo-2::/worktree')).toBe('Next workspace')
  })

  // use-missing-worktree-bounce rides this poll, so the failure branch must publish a verdict.
  it('reports the host-proven verdict from the same poll', async () => {
    const present = await mount()
    expect(present.current.resolution).toBe('present')
    present.unmount()

    answer = rpcFail('Selector not found', 'selector_not_found')
    const gone = await mount()
    // A transient repo-scan rejection also answers selector_not_found, so one miss stays unproven.
    expect(gone.current.resolution).toBe('unknown')
    await advance(3_000)
    expect(gone.current.resolution).toBe('missing')
    gone.unmount()

    // A dropped socket is not a deletion, so it must leave the verdict unproven.
    answer = rpcFail('Runtime busy', 'runtime_busy')
    const busy = await mount()
    expect(busy.current.resolution).toBe('unknown')
  })
})
