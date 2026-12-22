vi.mock('../notifications/push-registration', () => ({
  attachPushRegistration: () => () => {}
}))
import { createElement, Fragment } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcTestClient } from '../test-support/rpc-test-client'

const openHostLogicalClientMock = vi.fn()
const loadHostsMock = vi.fn()
const revival = vi.hoisted(() => ({ callback: null as null | ((reason: 'focus') => void) }))

// Why: the opener starts a descriptor status probe per connection; these fakes have no RPC surface.
const descriptorProbe = vi.hoisted(() => ({ start: vi.fn((..._args: unknown[]) => vi.fn()) }))
vi.mock('./runtime-status-probe', () => ({
  startRuntimeStatusProbe: (...args: unknown[]) => descriptorProbe.start(...args)
}))

vi.mock('./host-logical-client', () => ({
  openHostLogicalClient: (...args: unknown[]) => openHostLogicalClientMock(...args)
}))
vi.mock('./host-store', () => ({
  loadHosts: () => loadHostsMock()
}))
vi.mock('./connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: (callback: (reason: 'focus') => void) => {
    revival.callback = callback
    return () => {
      revival.callback = null
    }
  }
}))
vi.mock('./connection-log-background-flush', () => ({
  subscribeConnectionLogBackgroundFlush: () => () => {}
}))

import {
  useDisconnectHostClient,
  useForgetHostClient,
  useForceReconnect,
  useHostClient,
  useRefreshHostClient
} from './host-client-hooks'
import {
  deferred,
  HOST,
  mountProvidedHook,
  mountProvider,
  probe
} from './rpc-client-provider.test-fixture'

const fakeClient = () => rpcTestClient([])

const mountHost = () => mountProvidedHook(() => useHostClient(HOST.id))

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  openHostLogicalClientMock.mockReset()
  loadHostsMock.mockReset()
  revival.callback = null
})

afterEach(() => vi.useRealTimers())

describe('wanted host open recovery', () => {
  it('recovers after a transient catalog failure without remounting', async () => {
    const client = fakeClient()
    loadHostsMock.mockRejectedValueOnce(new Error('catalog unavailable')).mockResolvedValue([HOST])
    openHostLogicalClientMock.mockReturnValue(client)

    const host = await mountHost()
    expect(host.latest()).toMatchObject({ client: null, state: 'disconnected' })
    expect(loadHostsMock).toHaveBeenCalledOnce()

    await advance(1_000)

    expect(loadHostsMock).toHaveBeenCalledTimes(2)
    expect(openHostLogicalClientMock).toHaveBeenCalledOnce()
    expect(host.latest()).toMatchObject({ client, state: 'connected' })
  })

  it('recovers when a missing host appears in the catalog', async () => {
    const client = fakeClient()
    loadHostsMock.mockResolvedValueOnce([]).mockResolvedValueOnce([HOST])
    openHostLogicalClientMock.mockReturnValue(client)

    const host = await mountHost()
    await advance(1_000)

    expect(loadHostsMock).toHaveBeenCalledTimes(2)
    expect(host.latest()).toMatchObject({ client, state: 'connected' })
  })

  it('recovers after synchronous client construction fails', async () => {
    const client = fakeClient()
    loadHostsMock.mockResolvedValue([HOST])
    openHostLogicalClientMock.mockImplementationOnce(() => {
      throw new Error('bad transient profile')
    })
    openHostLogicalClientMock.mockReturnValueOnce(client)

    const host = await mountHost()
    await advance(1_000)

    expect(openHostLogicalClientMock).toHaveBeenCalledTimes(2)
    expect(host.latest()).toMatchObject({ client, state: 'connected' })
  })

  it('expedites recovery without resetting the failure tier', async () => {
    loadHostsMock
      .mockRejectedValueOnce(new Error('first failure'))
      .mockRejectedValueOnce(new Error('second failure'))
      .mockResolvedValueOnce([HOST])
    openHostLogicalClientMock.mockReturnValue(fakeClient())

    await mountHost()
    act(() => revival.callback?.('focus'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(loadHostsMock).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1_999)
    expect(loadHostsMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(loadHostsMock).toHaveBeenCalledTimes(3)
  })

  it('forgets demand while a retry is waiting', async () => {
    loadHostsMock.mockRejectedValue(new Error('catalog unavailable'))

    let forgetHostClient!: (hostId: string) => void
    await mountProvidedHook(() => {
      useHostClient(HOST.id)
      forgetHostClient = useForgetHostClient()
    })
    act(() => forgetHostClient(HOST.id))
    await vi.advanceTimersByTimeAsync(120_000)

    expect(loadHostsMock).toHaveBeenCalledOnce()
  })

  it('does not let a retired owner cancel a newer acquisition', async () => {
    const replacementLookup = deferred<(typeof HOST)[]>()
    loadHostsMock.mockResolvedValueOnce([HOST]).mockReturnValueOnce(replacementLookup.promise)
    const replacementClient = fakeClient()
    openHostLogicalClientMock
      .mockReturnValueOnce(fakeClient())
      .mockReturnValueOnce(replacementClient)

    let disconnectHostClient!: (hostId: string) => void
    let oldVisible = true
    let newVisible = false
    const mounted = await mountProvider(() =>
      createElement(
        Fragment,
        null,
        oldVisible
          ? probe(() => {
              useHostClient(HOST.id)
              disconnectHostClient = useDisconnectHostClient()
            })
          : null,
        newVisible
          ? probe(() => {
              useHostClient(HOST.id)
            })
          : null
      )
    )
    act(() => disconnectHostClient(HOST.id))
    newVisible = true
    await mounted.rerender()
    oldVisible = false
    await mounted.rerender()

    await act(async () => {
      replacementLookup.resolve([HOST])
      await replacementLookup.promise
    })
    expect(openHostLogicalClientMock).toHaveBeenCalledTimes(2)
    expect(replacementClient.close).not.toHaveBeenCalled()
  })

  it('keeps explicit reconnect demand through a pre-client failure', async () => {
    loadHostsMock
      .mockRejectedValueOnce(new Error('catalog unavailable'))
      .mockResolvedValueOnce([HOST])
    openHostLogicalClientMock.mockReturnValue(fakeClient())

    let forceReconnect!: ReturnType<typeof useForceReconnect>
    await mountProvidedHook(() => {
      forceReconnect = useForceReconnect()
    })
    await act(async () => {
      await forceReconnect?.(HOST.id)
    })
    await advance(1_000)

    expect(loadHostsMock).toHaveBeenCalledTimes(2)
    expect(openHostLogicalClientMock).toHaveBeenCalledOnce()
  })

  it('cancels an in-flight open after the final owner releases', async () => {
    const lookup = deferred<(typeof HOST)[]>()
    loadHostsMock.mockReturnValue(lookup.promise)
    openHostLogicalClientMock.mockReturnValue(fakeClient())

    let visible = true
    const mounted = await mountProvider(() =>
      visible
        ? probe(() => {
            useHostClient(HOST.id)
          })
        : null
    )
    expect(loadHostsMock).toHaveBeenCalledOnce()

    visible = false
    await mounted.rerender()
    await act(async () => {
      lookup.resolve([HOST])
      await lookup.promise
    })

    expect(openHostLogicalClientMock).not.toHaveBeenCalled()
  })

  it('ignores a canceled failure after a replacement client succeeds', async () => {
    const staleLookup = deferred<(typeof HOST)[]>()
    loadHostsMock.mockReturnValueOnce(staleLookup.promise).mockResolvedValueOnce([HOST])
    const client = fakeClient()
    openHostLogicalClientMock.mockReturnValue(client)

    let refreshHostClient!: (hostId: string) => void
    let replacement: ReturnType<typeof useHostClient> | null = null
    let showReplacement = false
    const mounted = await mountProvider(() =>
      createElement(
        Fragment,
        null,
        probe(() => {
          useHostClient(HOST.id)
          refreshHostClient = useRefreshHostClient()
        }),
        showReplacement
          ? probe(() => {
              replacement = useHostClient(HOST.id)
            })
          : null
      )
    )
    act(() => refreshHostClient(HOST.id))
    showReplacement = true
    await mounted.rerender()
    expect(replacement).toMatchObject({ client, state: 'connected' })

    await act(async () => {
      staleLookup.reject(new Error('stale catalog failure'))
      await Promise.resolve()
    })

    expect(replacement).toMatchObject({ client, state: 'connected' })
  })
})
