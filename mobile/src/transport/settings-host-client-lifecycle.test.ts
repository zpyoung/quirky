vi.mock('../notifications/push-registration', () => ({
  attachPushRegistration: () => () => {}
}))
import { createElement, useEffect, type ReactElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree, mountTreeAsync } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'
import { useAllHostClients } from './use-all-host-clients'
import { useFocusedSettingsHostClients } from './settings-host-client-connections'
import {
  RpcClientProvider,
  useRpcClientContext,
  type RpcClientContextValue
} from './client-context'
import { useHostClient, usePrimeHosts } from './host-client-hooks'
import { selectHomeAutoConnectHostIds } from './home-host-auto-connect'
import type { ConnectionState, HostProfile } from './types'
import { deferredPromise } from '../test-support/deferred-promise'

const connectMock = vi.fn()
const loadHostsMock = vi.fn()
const routeFocus = vi.hoisted(() => ({
  effect: null as null | (() => void | (() => void))
}))

// Why: the opener starts a descriptor status probe per connection; these fakes have no RPC surface.
vi.mock('./runtime-status-probe', () => ({
  startRuntimeStatusProbe: () => () => {}
}))
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    routeFocus.effect = effect
  }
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

type FakeClient = ReturnType<typeof makeFakeClient>

function makeFakeClient(state: ConnectionState) {
  const client = rpcTestClient([])
  client.getState.mockReturnValue(state)
  client.getReconnectAttempt.mockReturnValue(state === 'reconnecting' ? 4 : 0)
  return client
}

function host(id: string, lastConnected: number, extra: Partial<HostProfile> = {}): HostProfile {
  return {
    id,
    name: id,
    endpoint: `ws://${id}.internal:8787`,
    deviceToken: `token-${id}`,
    publicKeyB64: `key-${id}`,
    lastConnected,
    ...extra
  }
}

const HOSTS = [
  host('direct-recent', 50),
  host('lan-recent', 40),
  host('ssh-provider-recent', 30),
  host('folder-workspace-host', 20),
  host('offline-host', 10)
]
const HOST_IDS = HOSTS.map((profile) => profile.id)
const HOME_HOST_IDS = selectHomeAutoConnectHostIds(HOSTS)
const SETTINGS_ONLY_IDS = ['folder-workspace-host', 'offline-host']
const RETRY_HOST = host('ssh-retry-host', 1)
const UNPAIRED_HOST = host('settings-only-offline', 0, { deviceToken: '', publicKeyB64: '' })
const MANUAL_HOST = host('manual-host', 1)

let context: RpcClientContextValue | null = null

function ContextProbe(): null {
  context = useRpcClientContext()
  return null
}

function HomeProbe(): null {
  useAllHostClients(HOST_IDS, {
    autoConnectHostIds: HOME_HOST_IDS,
    closeUnusedOnRelease: true
  })
  const primeHosts = usePrimeHosts()
  useEffect(() => {
    primeHosts(HOSTS)
  }, [primeHosts])
  return null
}

function SettingsProbe({ hostIds = HOST_IDS }: { hostIds?: string[] }): null {
  useAllHostClients(hostIds, { closeUnusedOnRelease: true })
  return null
}

function FocusedSettingsProbe(): null {
  useFocusedSettingsHostClients(HOST_IDS)
  return null
}

function DetailProbe({ hostId }: { hostId: string }): null {
  useHostClient(hostId)
  return null
}

function RetrySettingsProbe(): null {
  useAllHostClients([RETRY_HOST.id], { closeUnusedOnRelease: true })
  return null
}

function PendingSettingsProbe(): null {
  useAllHostClients([UNPAIRED_HOST.id], { closeUnusedOnRelease: true })
  return null
}

function ManualHomeProbe({ selected }: { selected: boolean }): null {
  useAllHostClients([MANUAL_HOST.id], {
    autoConnectHostIds: selected ? [MANUAL_HOST.id] : [],
    closeUnusedOnRelease: true
  })
  return null
}

/** Screens are positional children, so a `null` slot keeps its siblings mounted. */
function app(...screens: (ReactElement | null)[]): ReactElement {
  return createElement(RpcClientProvider, null, createElement(ContextProbe), ...screens)
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function render(element: ReactElement): Promise<ReactTestRenderer> {
  const renderer = await mountTreeAsync(element)
  await settle()
  return renderer
}

async function show(renderer: ReactTestRenderer, element: ReactElement): Promise<void> {
  await act(async () => {
    renderer.update(element)
  })
  await settle()
}

function currentContext(): RpcClientContextValue {
  if (!context) {
    throw new Error('client context was not captured')
  }
  return context
}

function activeHostIds(): string[] {
  return currentContext()
    .getAllClients()
    .map(({ hostId }) => hostId)
    .sort()
}

/** Every dialled client by host, oldest first. */
function connectFakes(stateFor: (hostId: string) => ConnectionState = () => 'connected') {
  const clients = new Map<string, FakeClient[]>()
  connectMock.mockImplementation((profile: HostProfile) => {
    const client = makeFakeClient(stateFor(profile.id))
    clients.set(profile.id, [...(clients.get(profile.id) ?? []), client])
    return client
  })
  loadHostsMock.mockResolvedValue(HOSTS)
  return clients
}

/** Each listed host was dialled `closes.length` times, and each dial closed that often. */
function expectCloses(
  clients: Map<string, FakeClient[]>,
  hostIds: readonly string[],
  closes: number[]
): void {
  for (const hostId of hostIds) {
    expect(clients.get(hostId)?.map((client) => client.close.mock.calls.length)).toEqual(closes)
  }
}

beforeEach(() => {
  context = null
  routeFocus.effect = null
  connectMock.mockReset()
  loadHostsMock.mockReset()
})

describe('settings host client lifecycle', () => {
  it('closes settings-only clients while a mounted Home owner keeps its bounded set', async () => {
    const clients = connectFakes((id) => (id === 'offline-host' ? 'reconnecting' : 'connected'))
    const stack = (settingsVisible: boolean) =>
      app(createElement(HomeProbe), settingsVisible ? createElement(SettingsProbe) : null)

    const renderer = await render(stack(false))
    expect(activeHostIds()).toEqual([...HOME_HOST_IDS].sort())
    expect(connectMock).toHaveBeenCalledTimes(3)

    await show(renderer, stack(true))
    expect(activeHostIds()).toEqual([...HOST_IDS].sort())
    expect(connectMock).toHaveBeenCalledTimes(HOSTS.length)
    expect(loadHostsMock).toHaveBeenCalledTimes(HOME_HOST_IDS.length)

    await show(renderer, stack(false))
    expect(activeHostIds()).toEqual([...HOME_HOST_IDS].sort())
    expectCloses(clients, HOME_HOST_IDS, [0])
    expectCloses(clients, SETTINGS_ONLY_IDS, [1])

    await show(renderer, stack(true))
    expect(loadHostsMock).toHaveBeenCalledTimes(HOME_HOST_IDS.length)
    await show(renderer, stack(false))
    expect(activeHostIds()).toEqual([...HOME_HOST_IDS].sort())
    for (const hostId of HOME_HOST_IDS) {
      expect(clients.get(hostId)).toHaveLength(1)
    }
    expectCloses(clients, SETTINGS_ONLY_IDS, [1, 1])
  })

  it('leaves no zero-reference clients after repeated settings navigation', async () => {
    const clients = connectFakes(() => 'reconnecting')
    const settings = () => app(createElement(SettingsProbe))

    const renderer = await render(settings())
    expect(activeHostIds()).toEqual([...HOST_IDS].sort())

    await show(renderer, app(null))
    expect(activeHostIds()).toEqual([])
    expectCloses(clients, HOST_IDS, [1])

    await show(renderer, settings())
    await show(renderer, app(null))
    expect(activeHostIds()).toEqual([])
    expect(connectMock).toHaveBeenCalledTimes(HOSTS.length * 2)
    expectCloses(clients, HOST_IDS, [1, 1])
  })

  it('reconciles host-list changes without restarting retained or shared clients', async () => {
    const clients = connectFakes(() => 'reconnecting')
    const retainedHostId = 'direct-recent'
    const sharedHostId = 'lan-recent'
    const removedHostId = 'folder-workspace-host'
    const addedHostId = 'offline-host'
    const hostList = (hostIds: string[]) =>
      app(
        createElement(DetailProbe, { hostId: sharedHostId }),
        createElement(SettingsProbe, { hostIds })
      )

    const renderer = await render(hostList([retainedHostId, sharedHostId, removedHostId]))
    await show(renderer, hostList([retainedHostId, addedHostId]))

    expect(connectMock).toHaveBeenCalledTimes(4)
    expect(activeHostIds()).toEqual([addedHostId, retainedHostId, sharedHostId].sort())
    expectCloses(clients, [retainedHostId, sharedHostId, addedHostId], [0])
    expectCloses(clients, [removedHostId], [1])

    act(() => renderer.unmount())
    expectCloses(clients, [retainedHostId, sharedHostId, addedHostId], [1])
  })

  it('does not close a settings client still held by an active consumer', async () => {
    const clients = connectFakes()
    const detailHostId = 'folder-workspace-host'
    const detail = () => createElement(DetailProbe, { hostId: detailHostId })

    const renderer = await render(app(detail(), createElement(SettingsProbe)))
    await show(renderer, app(detail(), createElement(HomeProbe)))

    expect(activeHostIds()).toEqual([...HOME_HOST_IDS, detailHostId].sort())
    expectCloses(clients, [detailHostId], [0])

    act(() => renderer.unmount())
    expectCloses(clients, [detailHostId], [1])
  })

  it('keeps a reconnect alive when another consumer remains after settings leaves', async () => {
    const initialLookup = deferredPromise<HostProfile[]>()
    const retryLookup = deferredPromise<HostProfile[]>()
    loadHostsMock
      .mockReturnValueOnce(initialLookup.promise)
      .mockReturnValueOnce(retryLookup.promise)
    const initialClient = makeFakeClient('connected')
    const retryClient = makeFakeClient('reconnecting')
    connectMock.mockReturnValueOnce(initialClient).mockReturnValueOnce(retryClient)
    const retryApp = (settingsVisible: boolean) =>
      app(
        createElement(DetailProbe, { hostId: RETRY_HOST.id }),
        settingsVisible ? createElement(RetrySettingsProbe) : null
      )

    const renderer = mountTree(retryApp(true))
    await act(async () => {
      initialLookup.resolve([RETRY_HOST])
      await initialLookup.promise
    })

    const reconnect = currentContext().forceReconnect(RETRY_HOST.id)
    expect(initialClient.close).toHaveBeenCalledOnce()
    act(() => renderer.update(retryApp(false)))
    await act(async () => {
      retryLookup.resolve([RETRY_HOST])
      await retryLookup.promise
      await reconnect
    })

    expect(activeHostIds()).toEqual([RETRY_HOST.id])
    expect(retryClient.close).not.toHaveBeenCalled()
    act(() => renderer.unmount())
    expect(retryClient.close).toHaveBeenCalledOnce()
  })

  it('cancels a released open without cancelling a rapid replacement acquisition', async () => {
    const firstLookup = deferredPromise<HostProfile[]>()
    const secondLookup = deferredPromise<HostProfile[]>()
    loadHostsMock.mockReturnValueOnce(firstLookup.promise).mockReturnValueOnce(secondLookup.promise)
    const client = makeFakeClient('reconnecting')
    connectMock.mockReturnValue(client)
    const pendingApp = (visible: boolean) =>
      createElement(RpcClientProvider, null, visible ? createElement(PendingSettingsProbe) : null)

    const renderer = mountTree(pendingApp(true))
    act(() => renderer.update(pendingApp(false)))
    act(() => renderer.update(pendingApp(true)))
    await act(async () => {
      firstLookup.resolve([UNPAIRED_HOST])
      await firstLookup.promise
    })
    expect(connectMock).not.toHaveBeenCalled()

    await act(async () => {
      secondLookup.resolve([UNPAIRED_HOST])
      await secondLookup.promise
    })
    expect(connectMock).toHaveBeenCalledOnce()

    act(() => renderer.update(pendingApp(false)))
    expect(client.close).toHaveBeenCalledOnce()
  })

  it('preserves Home ownership when re-pairing replaces a selected host client', async () => {
    const clients = connectFakes()
    const replacedHostId = HOME_HOST_IDS[0]!
    const replacementApp = (detailVisible: boolean, settingsVisible: boolean) =>
      app(
        createElement(HomeProbe),
        detailVisible ? createElement(DetailProbe, { hostId: replacedHostId }) : null,
        settingsVisible ? createElement(SettingsProbe) : null
      )

    const renderer = await render(replacementApp(false, false))
    act(() => currentContext().refreshHostClient(replacedHostId))
    expectCloses(clients, [replacedHostId], [1])

    await show(renderer, replacementApp(true, false))
    const replacementClient = clients.get(replacedHostId)?.[1]
    expect(replacementClient).toBeDefined()

    await show(renderer, replacementApp(false, true))
    act(() => renderer.update(replacementApp(false, false)))

    expect(activeHostIds()).toEqual([...HOME_HOST_IDS].sort())
    expect(replacementClient?.close).not.toHaveBeenCalled()
    act(() => renderer.unmount())
    expect(replacementClient?.close).toHaveBeenCalledOnce()
  })

  it('releases a manual host after Home demotes or stops tracking it', async () => {
    const clients = connectFakes(() => 'reconnecting')
    loadHostsMock.mockResolvedValue([MANUAL_HOST])
    const manualApp = (selected: boolean, homeVisible = true) =>
      app(homeVisible ? createElement(ManualHomeProbe, { selected }) : null)
    const reconnect = async () =>
      act(async () => {
        await currentContext().forceReconnect(MANUAL_HOST.id)
      })

    const renderer = mountTree(manualApp(false))
    await reconnect()
    expect(activeHostIds()).toEqual([MANUAL_HOST.id])

    await show(renderer, manualApp(true))
    expect(activeHostIds()).toEqual([MANUAL_HOST.id])

    await show(renderer, manualApp(false))
    expect(activeHostIds()).toEqual([])
    expectCloses(clients, [MANUAL_HOST.id], [1])

    await reconnect()
    expect(activeHostIds()).toEqual([MANUAL_HOST.id])
    expect(clients.get(MANUAL_HOST.id)).toHaveLength(2)

    act(() => renderer.update(manualApp(false, false)))
    expect(activeHostIds()).toEqual([])
    expectCloses(clients, [MANUAL_HOST.id], [1, 1])

    act(() => renderer.unmount())
    expectCloses(clients, [MANUAL_HOST.id], [1, 1])
  })

  it('releases settings-only clients on blur while shared owners stay mounted', async () => {
    const clients = connectFakes(() => 'reconnecting')
    const detailHostId = 'folder-workspace-host'
    const owned = [...HOME_HOST_IDS, detailHostId]

    await render(
      app(
        createElement(HomeProbe),
        createElement(DetailProbe, { hostId: detailHostId }),
        createElement(FocusedSettingsProbe)
      )
    )
    expect(activeHostIds()).toEqual([...owned].sort())

    let blur: void | (() => void)
    await act(async () => {
      blur = routeFocus.effect?.()
    })
    await settle()
    expect(activeHostIds()).toEqual([...HOST_IDS].sort())

    await act(async () => {
      blur?.()
    })
    await settle()
    expect(activeHostIds()).toEqual([...owned].sort())
    expectCloses(clients, owned, [0])
    expectCloses(clients, ['offline-host'], [1])
  })
})
