import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from './types'
import type { MobileConnectionPath } from './stable-logical-rpc-client'

const push = vi.hoisted(() => ({ attach: vi.fn(), detach: vi.fn() }))
vi.mock('../notifications/push-registration', () => ({ attachPushRegistration: push.attach }))

// Why: the opener starts a descriptor status probe per connection; these fakes have no RPC surface.
const descriptorProbe = vi.hoisted(() => {
  const stop = vi.fn()
  return {
    stop,
    start: vi.fn((_client: unknown, _onStatus: (status: unknown) => void) => stop),
    record: vi.fn()
  }
})
vi.mock('./runtime-status-probe', () => ({
  startRuntimeStatusProbe: (client: unknown, onStatus: (status: unknown) => void) =>
    descriptorProbe.start(client, onStatus)
}))
vi.mock('./host-descriptor-recorder', () => ({
  recordHostDescriptorFromStatus: (...args: unknown[]) => descriptorProbe.record(...args)
}))

const connectMock = vi.fn()
const loadHostsMock = vi.fn()

vi.mock('./rpc-client', () => ({
  connect: (...args: unknown[]) => connectMock(...args)
}))
vi.mock('./host-logical-client', () => ({
  openHostLogicalClient: (...args: unknown[]) => connectMock(...args)
}))
vi.mock('./host-store', () => ({
  loadHosts: () => loadHostsMock()
}))
vi.mock('./connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: () => () => {}
}))
vi.mock('./connection-log-background-flush', () => ({
  subscribeConnectionLogBackgroundFlush: () => () => {}
}))

import {
  useDisconnectHostClient,
  useForceReconnect,
  useHostClient,
  usePrimeHosts,
  useRefreshHostClient
} from './host-client-hooks'
import { useAllHostClients } from './use-all-host-clients'
import { selectHomeAutoConnectHostIds } from './home-host-auto-connect'
import {
  deferred,
  HOST,
  mountProvidedHook,
  mountProvider,
  probe
} from './rpc-client-provider.test-fixture'

const HOST_TWO = { ...HOST, id: 'host-2', name: 'Host 2', deviceToken: 'token-2' }

function makeFakeClient(
  initialState: ConnectionState,
  activePath: MobileConnectionPath = 'tailscale'
) {
  let state = initialState
  const listeners = new Set<(state: ConnectionState) => void>()
  const closeMock = vi.fn()
  return {
    ...rpcTestClient([]),
    getState: () => state,
    getActivePath: () => activePath,
    onStateChange: (listener: (state: ConnectionState) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close: closeMock,
    closeMock,
    emitState: (next: ConnectionState) => {
      state = next
      for (const listener of listeners) {
        listener(next)
      }
    }
  }
}

function mountHost(hostId: string) {
  return mountProvidedHook(() => ({
    hook: useHostClient(hostId),
    disconnectHost: useDisconnectHostClient()
  }))
}

beforeEach(() => {
  push.attach.mockReset().mockReturnValue(push.detach)
  push.detach.mockReset()
  connectMock.mockReset()
  loadHostsMock.mockReset()
})

describe('useHostClient', () => {
  it('rebinds the client and its authenticated identity together across cached hosts', async () => {
    const client1 = makeFakeClient('connected')
    const client2 = makeFakeClient('connected')
    connectMock.mockReturnValueOnce(client1).mockReturnValueOnce(client2)
    loadHostsMock.mockResolvedValue([HOST, HOST_TWO])

    let selectedHostId = HOST.id
    const mounted = await mountProvidedHook(() => {
      const selected = useHostClient(selectedHostId)
      useHostClient(HOST_TWO.id)
      return selected
    })
    expect(mounted.latest().client).toBe(client1)
    expect(mounted.latest()).toMatchObject({
      clientId: HOST.deviceToken,
      state: 'connected'
    })

    selectedHostId = HOST_TWO.id
    await act(async () => client2.emitState('disconnected'))
    await mounted.rerender()

    expect(mounted.latest().client).toBe(client2)
    expect(mounted.latest()).toMatchObject({
      clientId: HOST_TWO.deviceToken,
      state: 'disconnected'
    })
    expect(connectMock).toHaveBeenCalledTimes(2)
  })

  it('shows connecting while a reused screen resolves an uncached host', async () => {
    connectMock.mockReturnValue(makeFakeClient('connected'))
    loadHostsMock.mockResolvedValueOnce([HOST]).mockReturnValueOnce(new Promise<never>(() => {}))

    let selectedHostId = HOST.id
    const mounted = await mountProvidedHook(() => useHostClient(selectedHostId).state)
    expect(mounted.latest()).toBe('connected')

    // The unresolved-open window is amber, not grey, so a host swap never flashes a dead host.
    selectedHostId = 'missing-host'
    await mounted.rerender()
    expect(mounted.latest()).toBe('connecting')
    await mounted.rerender()
    expect(mounted.latest()).toBe('connecting')
  })

  it('drops the closed client when the host entry is removed', async () => {
    const fake = makeFakeClient('connected')
    connectMock.mockReturnValue(fake)
    loadHostsMock.mockResolvedValue([HOST])

    const host = await mountHost(HOST.id)
    expect(host.latest().hook.client).not.toBeNull()
    expect(host.latest().hook.state).toBe('connected')

    // Disconnect deletes the entry; the hook must not keep handing out the closed client.
    await act(async () => host.latest().disconnectHost(HOST.id))
    expect(fake.closeMock).toHaveBeenCalled()
    expect(host.latest().hook.client).toBeNull()
    expect(host.latest().hook.state).toBe('disconnected')
  })

  it('closes an ownerless reconnect after disconnect retires a mounted owner', async () => {
    const initialClient = makeFakeClient('connected')
    const replacementClient = makeFakeClient('connected')
    connectMock.mockReturnValueOnce(initialClient).mockReturnValueOnce(replacementClient)
    loadHostsMock.mockResolvedValue([HOST])
    let disconnectHost!: (hostId: string) => void
    let reconnectHost!: ReturnType<typeof useForceReconnect>
    let visible = true

    const mounted = await mountProvider(() =>
      visible
        ? probe(() => {
            useAllHostClients([HOST.id], { closeUnusedOnRelease: true })
            disconnectHost = useDisconnectHostClient()
            reconnectHost = useForceReconnect()
          })
        : null
    )
    await act(async () => {
      disconnectHost(HOST.id)
      await reconnectHost?.(HOST.id)
    })
    visible = false
    await mounted.rerender()

    expect(initialClient.closeMock).toHaveBeenCalledOnce()
    expect(replacementClient.closeMock).toHaveBeenCalledOnce()
  })

  it('reports disconnected instead of hanging when the host id is unknown', async () => {
    loadHostsMock.mockResolvedValue([])

    const host = await mountHost('missing-host')
    expect(connectMock).not.toHaveBeenCalled()
    expect(host.latest().hook.client).toBeNull()
    expect(host.latest().hook.state).toBe('disconnected')
  })

  it('seeds connecting during the async open instead of flashing disconnected', async () => {
    const lookup = deferred<(typeof HOST)[]>()
    connectMock.mockReturnValue(makeFakeClient('connecting'))
    loadHostsMock.mockReturnValue(lookup.promise)

    const mounted = await mountProvidedHook(() => useHostClient(HOST.id).state)
    expect(mounted.latest()).toBe('connecting')

    await act(async () => {
      lookup.resolve([HOST])
      await lookup.promise
    })
    expect(mounted.latest()).toBe('connecting')
    expect(mounted.renders).not.toContain('disconnected')
  })

  it('keeps Retry amber through forceReconnect instead of grey-then-amber', async () => {
    const first = makeFakeClient('connected')
    const second = makeFakeClient('connecting')
    connectMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
    loadHostsMock.mockResolvedValue([HOST])

    let forceReconnect!: ReturnType<typeof useForceReconnect>
    const mounted = await mountProvidedHook(() => {
      forceReconnect = useForceReconnect()
      return useHostClient(HOST.id).state
    })
    expect(mounted.latest()).toBe('connected')

    await act(async () => {
      await forceReconnect?.(HOST.id)
    })
    expect(first.closeMock).toHaveBeenCalled()
    expect(mounted.latest()).toBe('connecting')
    expect(mounted.renders).not.toContain('disconnected')
  })

  it('refreshes a connected owned client onto the saved row after an endpoint edit', async () => {
    const connectedClient = makeFakeClient('connected', 'lan')
    const replacement = makeFakeClient('connecting', 'tailscale')
    connectMock.mockReturnValueOnce(connectedClient).mockReturnValueOnce(replacement)
    loadHostsMock.mockResolvedValue([HOST])
    const edited = { ...HOST, endpoint: 'ws://100.101.102.103:6768' }

    let refreshHostClient!: (hostId: string) => void
    let primeHosts!: ReturnType<typeof usePrimeHosts>
    const mounted = await mountProvidedHook(() => {
      refreshHostClient = useRefreshHostClient()
      primeHosts = usePrimeHosts()
      return useHostClient(HOST.id).state
    })
    // A failed post-save re-prime leaves the pre-edit profile cached.
    act(() => primeHosts([HOST]))
    loadHostsMock.mockResolvedValue([edited])
    const rendersBeforeRefresh = mounted.renders.length

    await act(async () => {
      refreshHostClient(HOST.id)
      await Promise.resolve()
    })

    expect(connectedClient.closeMock).toHaveBeenCalled()
    expect(connectedClient.notifyForeground).not.toHaveBeenCalled()
    expect(connectMock.mock.calls[1]?.[0]).toEqual(edited)
    // The owner reads amber through the rebuild, never a grey flash.
    expect(mounted.renders.slice(rendersBeforeRefresh)).not.toContain('disconnected')
  })

  it('does not open a client after the host is closed during an in-flight lookup', async () => {
    const lookup = deferred<(typeof HOST)[]>()
    const fake = makeFakeClient('connected')
    connectMock.mockReturnValue(fake)
    loadHostsMock.mockReturnValue(lookup.promise)

    const host = await mountHost(HOST.id)
    expect(loadHostsMock).toHaveBeenCalledOnce()

    act(() => host.latest().disconnectHost(HOST.id))
    await act(async () => {
      lookup.resolve([HOST])
      await lookup.promise
    })

    expect(connectMock).not.toHaveBeenCalled()
    expect(fake.closeMock).not.toHaveBeenCalled()
  })

  it('does not open a client after provider unmount during an in-flight lookup', async () => {
    const lookup = deferred<(typeof HOST)[]>()
    connectMock.mockReturnValue(makeFakeClient('connected'))
    loadHostsMock.mockReturnValue(lookup.promise)

    const host = await mountHost(HOST.id)
    expect(loadHostsMock).toHaveBeenCalledOnce()
    await host.unmount()
    await act(async () => {
      lookup.resolve([HOST])
      await lookup.promise
    })

    expect(connectMock).not.toHaveBeenCalled()
  })
})

describe('useAllHostClients', () => {
  it('only opens the requested startup subset', async () => {
    connectMock.mockReturnValue(makeFakeClient('connected'))
    loadHostsMock.mockResolvedValue([HOST, HOST_TWO])

    await mountProvidedHook(() =>
      useAllHostClients([HOST.id, HOST_TWO.id], { autoConnectHostIds: [HOST_TWO.id] })
    )

    expect(connectMock).toHaveBeenCalledOnce()
    expect(connectMock).toHaveBeenCalledWith(HOST_TWO, expect.any(Function))
  })

  it('closes a demoted Home client when the recent-host set rotates', async () => {
    const hosts = ['host-a', 'host-b', 'host-c', 'host-d'].map((id, index) => ({
      ...HOST,
      id,
      lastConnected: 4 - index
    }))
    const clients = new Map<string, ReturnType<typeof makeFakeClient>>()
    connectMock.mockImplementation((profile: typeof HOST) => {
      const client = makeFakeClient('connected')
      clients.set(profile.id, client)
      return client
    })
    loadHostsMock.mockResolvedValue(hosts)

    let profiles = hosts
    const mounted = await mountProvidedHook(() =>
      useAllHostClients(
        profiles.map((host) => host.id),
        {
          autoConnectHostIds: selectHomeAutoConnectHostIds(profiles),
          closeUnusedOnRelease: true
        }
      )
        .map(({ hostId }) => hostId)
        .sort()
    )
    expect(mounted.latest()).toEqual(['host-a', 'host-b', 'host-c'])

    profiles = hosts.map((host) => (host.id === 'host-d' ? { ...host, lastConnected: 5 } : host))
    await mounted.rerender()

    expect(connectMock).toHaveBeenCalledTimes(4)
    expect(mounted.latest()).toEqual(['host-a', 'host-b', 'host-d'])
    expect(clients.get('host-a')?.closeMock).not.toHaveBeenCalled()
    expect(clients.get('host-b')?.closeMock).not.toHaveBeenCalled()
    expect(clients.get('host-c')?.closeMock).toHaveBeenCalledOnce()
    expect(clients.get('host-d')?.closeMock).not.toHaveBeenCalled()
  })

  it('retains connect-all behavior when no startup subset is provided', async () => {
    connectMock.mockReturnValue(makeFakeClient('connected'))
    loadHostsMock.mockResolvedValue([HOST, HOST_TWO])

    await mountProvidedHook(() => useAllHostClients([HOST.id, HOST_TWO.id]))

    expect(connectMock).toHaveBeenCalledTimes(2)
  })

  it('allows an excluded host to connect manually', async () => {
    connectMock.mockReturnValue(makeFakeClient('connected'))
    loadHostsMock.mockResolvedValue([HOST])

    let reconnect!: ReturnType<typeof useForceReconnect>
    await mountProvider(() =>
      probe(() => {
        useAllHostClients([HOST.id], { autoConnectHostIds: [] })
        reconnect = useForceReconnect()
      })
    )
    expect(connectMock).not.toHaveBeenCalled()
    await act(async () => {
      await reconnect?.(HOST.id)
    })
    expect(connectMock).toHaveBeenCalledOnce()
  })
})

it('owns push registration for a paired host without mounting the home screen', async () => {
  const client = makeFakeClient('handshaking')
  connectMock.mockReturnValue(client)
  loadHostsMock.mockResolvedValue([HOST])
  const host = await mountHost(HOST.id)
  expect(push.attach).not.toHaveBeenCalled()
  await act(async () => client.emitState('connected'))
  expect(push.attach).toHaveBeenCalledExactlyOnceWith(HOST.id, client)
  await act(async () => client.emitState('connected'))
  expect(push.attach).toHaveBeenCalledOnce()
  await act(async () => client.emitState('disconnected'))
  expect(push.detach).toHaveBeenCalledOnce()
  await act(async () => client.emitState('connected'))
  expect(push.attach).toHaveBeenCalledTimes(2)
  await host.unmount()
  expect(push.detach).toHaveBeenCalledTimes(2)
})

it('reads each connected host descriptor once per connection and records what lands', async () => {
  descriptorProbe.start.mockClear()
  descriptorProbe.stop.mockClear()
  descriptorProbe.record.mockClear()
  const client = makeFakeClient('handshaking')
  connectMock.mockReturnValue(client)
  loadHostsMock.mockResolvedValue([HOST])
  const host = await mountHost(HOST.id)
  expect(descriptorProbe.start).not.toHaveBeenCalled()
  await act(async () => client.emitState('connected'))
  await act(async () => client.emitState('connected'))
  expect(descriptorProbe.start).toHaveBeenCalledOnce()
  const onStatus = descriptorProbe.start.mock.calls[0]![1]
  onStatus({ machineName: 'Studio', hostPlatform: 'darwin' })
  onStatus(null)
  expect(descriptorProbe.record).toHaveBeenCalledExactlyOnceWith(HOST.id, {
    machineName: 'Studio',
    hostPlatform: 'darwin'
  })
  await act(async () => client.emitState('disconnected'))
  expect(descriptorProbe.stop).toHaveBeenCalledOnce()
  await act(async () => client.emitState('connected'))
  expect(descriptorProbe.start).toHaveBeenCalledTimes(2)
  await host.unmount()
  expect(descriptorProbe.stop).toHaveBeenCalledTimes(2)
})

it('registers an already authenticated host and detaches on explicit disconnect', async () => {
  const client = makeFakeClient('connected')
  connectMock.mockReturnValue(client)
  loadHostsMock.mockResolvedValue([HOST])
  const host = await mountHost(HOST.id)
  expect(push.attach).toHaveBeenCalledExactlyOnceWith(HOST.id, client)
  await act(async () => host.latest().disconnectHost(HOST.id))
  expect(push.detach).toHaveBeenCalledOnce()
  await host.unmount()
  expect(push.detach).toHaveBeenCalledOnce()
})
