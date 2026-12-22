import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { useHostStatusGates, type HostStatusGates } from './host-status-gates'
import type { RpcClient } from './rpc-client'
import type { RpcResponse } from './types'

const recordHostAppVersionMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('./host-app-version-store', () => ({
  recordHostAppVersion: (...args: unknown[]) => recordHostAppVersionMock(...args)
}))

const recordDescriptorFromStatusMock = vi.hoisted(() => vi.fn())

vi.mock('./host-descriptor-recorder', () => ({
  recordHostDescriptorFromStatus: (...args: unknown[]) => recordDescriptorFromStatusMock(...args)
}))

type GateProps = {
  hostId: string
  client: RpcClient
  connState: 'connected' | 'disconnected'
}

function mountGates(client: RpcClient) {
  return mountHookAsync((props: GateProps) => useHostStatusGates(props), {
    hostId: 'host-1',
    client,
    connState: 'connected'
  })
}

function pendingReply() {
  let resolve!: (response: RpcResponse) => void
  const promise = new Promise<RpcResponse>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('useHostStatusGates', () => {
  beforeEach(() => {
    recordDescriptorFromStatusMock.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('clears every prior-host gate and ignores its late response while the client is replaced', async () => {
    const oldStatus = pendingReply()
    const oldClient = rpcTestClient(() => oldStatus.promise)
    const newClient = rpcTestClient([
      rpcOk({ capabilities: ['terminal.quick-commands.v1'], floatingWorkspaceEnabled: true })
    ])
    const firstRenderByHost = new Map<string, HostStatusGates>()
    const gates = await mountHookAsync(
      (props: GateProps) => {
        const read = useHostStatusGates(props)
        if (!firstRenderByHost.has(props.hostId)) {
          firstRenderByHost.set(props.hostId, read)
        }
        return read
      },
      { hostId: 'host-1', client: oldClient, connState: 'connected' }
    )

    await gates.rerenderAsync({ hostId: 'host-2', client: newClient, connState: 'connected' })
    expect(firstRenderByHost.get('host-2')).toMatchObject({
      hostCapabilities: [],
      floatingWorkspaceEnabled: false,
      compatVerdict: { kind: 'ok' }
    })
    const newHostGates = {
      hostCapabilities: ['terminal.quick-commands.v1'],
      floatingWorkspaceEnabled: true
    }
    expect(gates.current).toMatchObject(newHostGates)

    await act(async () => {
      oldStatus.resolve(
        rpcOk({ capabilities: ['browser.screencast.v1'], floatingWorkspaceEnabled: true })
      )
      await oldStatus.promise
    })
    expect(gates.current).toMatchObject(newHostGates)
    expect(oldClient.sendRequest).toHaveBeenCalledOnce()
    expect(newClient.sendRequest).toHaveBeenCalledOnce()
  })

  it('loads gates from the connected host', async () => {
    const client = rpcTestClient(() =>
      rpcOk({
        appVersion: '1.4.191',
        capabilities: ['browser.screencast.v1'],
        floatingWorkspaceEnabled: true,
        machineName: 'studio',
        hostPlatform: 'darwin',
        deviceScope: 'runtime'
      })
    )
    const gates = await mountGates(client)

    expect(gates.current).toMatchObject({
      desktopAppVersion: '1.4.191',
      hostCapabilities: ['browser.screencast.v1'],
      floatingWorkspaceEnabled: true,
      deviceScope: 'runtime'
    })
    expect(client.sendRequest).toHaveBeenCalledOnce()
    expect(recordHostAppVersionMock).toHaveBeenCalledWith('host-1', '1.4.191')
    expect(recordDescriptorFromStatusMock).toHaveBeenCalledWith(
      'host-1',
      expect.objectContaining({ machineName: 'studio', hostPlatform: 'darwin' })
    )
  })

  it('keeps the proven gates while the same client reconnects, pending until it re-answers', async () => {
    const reconnect = pendingReply()
    const replies = [
      rpcOk({ capabilities: ['browser.screencast.v1'], floatingWorkspaceEnabled: true }),
      reconnect.promise
    ]
    const client = rpcTestClient(() => replies.shift()!)
    const gates = await mountGates(client)
    const connected = { hostId: 'host-1', client, connState: 'connected' as const }
    const proven = {
      hostCapabilities: ['browser.screencast.v1'],
      floatingWorkspaceEnabled: true
    }
    expect(gates.current.floatingWorkspaceEnabled).toBe(true)

    await gates.rerenderAsync({ ...connected, connState: 'disconnected' })
    // The drop invalidates nothing the host already proved.
    expect(gates.current).toMatchObject({ ...proven, statusPending: false })

    await gates.rerenderAsync(connected)
    expect(gates.current).toMatchObject({ ...proven, statusPending: true })

    await act(async () => {
      reconnect.resolve(
        rpcOk({ capabilities: ['terminal.quick-commands.v1'], floatingWorkspaceEnabled: true })
      )
      await reconnect.promise
    })
    expect(gates.current).toMatchObject({
      hostCapabilities: ['terminal.quick-commands.v1'],
      floatingWorkspaceEnabled: true,
      statusPending: false
    })
  })

  it('fails closed when the same host reconnects on a replaced client', async () => {
    const gates = await mountGates(
      rpcTestClient([
        rpcOk({ capabilities: ['browser.screencast.v1'], floatingWorkspaceEnabled: true })
      ])
    )
    expect(gates.current.hostCapabilities).toEqual(['browser.screencast.v1'])

    await gates.rerenderAsync({
      hostId: 'host-1',
      client: rpcTestClient(() => new Promise<never>(() => {})),
      connState: 'connected'
    })
    expect(gates.current).toMatchObject({ hostCapabilities: [], statusPending: true })
  })

  it('re-reads a status that failed while the connection stayed up', async () => {
    vi.useFakeTimers()
    const client = rpcTestClient([])
    client.sendRequest.mockRejectedValueOnce(new Error('request timed out')).mockResolvedValueOnce(
      rpcOk({
        capabilities: ['browser.screencast.v1'],
        floatingWorkspaceEnabled: true,
        machineName: 'studio'
      })
    )
    const gates = await mountGates(client)
    // Settled closed rather than pending, so a failed read never traps the host screen.
    expect(gates.current).toMatchObject({
      hostCapabilities: [],
      statusPending: false,
      statusReadable: false
    })
    expect(recordDescriptorFromStatusMock).not.toHaveBeenCalled()

    await advance(1_000)
    expect(client.sendRequest).toHaveBeenCalledTimes(2)
    expect(gates.current).toMatchObject({
      hostCapabilities: ['browser.screencast.v1'],
      statusPending: false,
      statusReadable: true
    })
    expect(recordDescriptorFromStatusMock).toHaveBeenCalledWith(
      'host-1',
      expect.objectContaining({ machineName: 'studio' })
    )
  })

  it('settles closed on a refusal and re-reads until the host answers', async () => {
    vi.useFakeTimers()
    const client = rpcTestClient([
      rpcFail('busy', 'unavailable'),
      rpcOk({ capabilities: ['browser.screencast.v1'] })
    ])
    const gates = await mountGates(client)
    expect(gates.current).toMatchObject({ statusPending: false, statusReadable: false })

    await advance(1_000)
    expect(client.sendRequest).toHaveBeenCalledTimes(2)
    expect(gates.current).toMatchObject({
      hostCapabilities: ['browser.screencast.v1'],
      statusReadable: true
    })
  })

  it('settles closed and stops on a status this app cannot decode', async () => {
    vi.useFakeTimers()
    const client = rpcTestClient(() => rpcOk('not a status'))
    const gates = await mountGates(client)
    expect(gates.current).toMatchObject({ statusPending: false, statusReadable: false })

    await advance(60_000)
    expect(client.sendRequest).toHaveBeenCalledOnce()
  })

  it('stops re-reading once the host screen unmounts', async () => {
    vi.useFakeTimers()
    const client = rpcTestClient([])
    client.sendRequest.mockRejectedValue(new Error('request timed out'))
    const gates = await mountGates(client)

    gates.unmount()
    await advance(60_000)
    expect(client.sendRequest).toHaveBeenCalledOnce()
  })
})
