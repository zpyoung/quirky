import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { MobileWebBundleFetchResult } from '../transport/mobile-web-bundle-fetch'

const push = vi.hoisted(() => ({ attach: vi.fn(), detach: vi.fn() }))
vi.mock('../notifications/push-registration', () => ({ attachPushRegistration: push.attach }))

const connectMock = vi.hoisted(() => vi.fn())
const loadHostsMock = vi.hoisted(() => vi.fn())
const fetchMock = vi.hoisted(() => vi.fn())

vi.mock('../transport/rpc-client', () => ({
  connect: (...args: unknown[]) => connectMock(...args)
}))
vi.mock('../transport/host-logical-client', () => ({
  openHostLogicalClient: (...args: unknown[]) => connectMock(...args)
}))
vi.mock('../transport/host-store', () => ({ loadHosts: () => loadHostsMock() }))
// Why: the opener starts a descriptor status probe per connection; these fakes have no RPC surface.
vi.mock('../transport/runtime-status-probe', () => ({ startRuntimeStatusProbe: () => () => {} }))
vi.mock('../transport/connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: () => () => {}
}))
vi.mock('../transport/connection-log-background-flush', () => ({
  subscribeConnectionLogBackgroundFlush: () => () => {}
}))
vi.mock('../transport/mobile-web-bundle-fetch', () => ({
  fetchMobileWebBundle: (...args: unknown[]) => fetchMock(...args)
}))

import { RpcClientProvider } from '../transport/client-context'
import { useMobileWebBundleProbe } from './use-mobile-web-bundle-probe'

const HOST = {
  id: 'host-1',
  name: 'Host 1',
  endpoint: 'ws://127.0.0.1:1',
  deviceToken: 'token',
  publicKeyB64: 'key',
  lastConnected: 0
}

async function renderProbe(hostId: string | null) {
  let latest: ReturnType<typeof useMobileWebBundleProbe> | null = null

  function Probe(): null {
    latest = useMobileWebBundleProbe(hostId)
    return null
  }

  const tree = await mountTreeAsync(createElement(RpcClientProvider, null, createElement(Probe)))
  const read = () => {
    if (!latest) {
      throw new Error('probe did not render')
    }
    return latest
  }
  return {
    get state() {
      return read().state
    },
    get awaitingHost() {
      return read().awaitingHost
    },
    run: async () => {
      await act(async () => {
        read().run()
      })
    },
    unmount: async () => {
      await act(async () => {
        tree.unmount()
      })
    }
  }
}

function fetchedBundle(): MobileWebBundleFetchResult {
  return {
    manifest: {
      schemaVersion: 1,
      buildId: 'a'.repeat(64),
      minCompatibleRuntimeProtocolVersion: 2,
      runtimeProtocolVersion: 2,
      entrypoint: 'index.html',
      totalBytes: 3,
      assets: [
        { path: 'index.html', sha256: 'b'.repeat(64), byteLength: 3, contentType: 'text/html' }
      ]
    },
    assets: new Map([['index.html', new Uint8Array([1, 2, 3])]]),
    totalBytes: 3,
    elapsedMs: 12
  }
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

beforeEach(() => {
  push.attach.mockReset().mockReturnValue(push.detach)
  push.detach.mockReset()
  connectMock.mockReset().mockReturnValue(rpcTestClient([]))
  loadHostsMock.mockReset().mockResolvedValue([HOST])
  fetchMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useMobileWebBundleProbe', () => {
  it('dials no host until the row is tapped', async () => {
    const probe = await renderProbe(HOST.id)

    expect(connectMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(probe.state).toEqual({ status: 'idle' })

    fetchMock.mockResolvedValue(fetchedBundle())
    await probe.run()

    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(probe.state).toEqual({
      status: 'done',
      buildId: 'a'.repeat(64),
      assetCount: 1,
      totalBytes: 3,
      elapsedMs: 12
    })
    expect(probe.awaitingHost).toBe(false)
  })

  it.each([
    [
      'the host code when the desktop refused',
      'invalid_argument: mobile_web_bundle_unavailable',
      'mobile_web_bundle_unavailable'
    ],
    [
      'a schema refusal, which carries no code, as its message',
      'invalid_argument: Invalid input: expected string, received number',
      'invalid_argument: Invalid input: expected string, received number'
    ]
  ])('reports %s', async (_name, message, detail) => {
    fetchMock.mockRejectedValue(new Error(message))
    const probe = await renderProbe(HOST.id)

    await probe.run()

    expect(probe.state).toEqual({ status: 'failed', detail })
  })

  it('fails without dialling when no host is paired', async () => {
    const probe = await renderProbe(null)

    await probe.run()

    expect(connectMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(probe.state).toEqual({ status: 'failed', detail: 'no paired host to fetch from' })
  })

  it('gives up on a host whose client never arrives instead of waiting forever', async () => {
    vi.useFakeTimers()
    // A host missing from the store never gets a client, which would leave the row disabled.
    loadHostsMock.mockResolvedValue([])
    const probe = await renderProbe(HOST.id)

    await probe.run()
    expect(probe.state).toEqual({ status: 'running' })
    expect(probe.awaitingHost).toBe(true)

    await advance(9_999)
    expect(probe.state).toEqual({ status: 'running' })

    await advance(1)
    expect(probe.state).toEqual({ status: 'failed', detail: 'no client for the host within 10s' })
    expect(probe.awaitingHost).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not clear the deadline for a host that did arrive', async () => {
    vi.useFakeTimers()
    fetchMock.mockReturnValue(new Promise(() => {}))
    const probe = await renderProbe(HOST.id)

    await probe.run()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await advance(60_000)

    // A slow fetch is not a host that never opened: the deadline covers acquiring the client only.
    expect(probe.state).toEqual({ status: 'running' })
  })

  type Held = ReturnType<typeof deferredPromise<MobileWebBundleFetchResult>>

  it.each([
    ['a result', (run: Held) => run.resolve({ ...fetchedBundle(), elapsedMs: 999 })],
    [
      'a failure',
      (run: Held) => run.reject(new Error('invalid_argument: mobile_web_bundle_unavailable'))
    ]
  ])('ignores %s from a run the screen already moved on from', async (_name, settleStale) => {
    const first = deferredPromise<MobileWebBundleFetchResult>()
    const second = deferredPromise<MobileWebBundleFetchResult>()
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const probe = await renderProbe(HOST.id)

    await probe.run()
    await probe.run()
    settleStale(first)
    await settle()
    expect(probe.state).toEqual({ status: 'running' })

    second.resolve(fetchedBundle())
    await settle()
    expect(probe.state).toMatchObject({ status: 'done', elapsedMs: 12 })
  })

  it('aborts the run it started when the screen goes away', async () => {
    const captured: { signal: AbortSignal | null } = { signal: null }
    fetchMock.mockImplementation((args: { signal?: AbortSignal }) => {
      captured.signal = args.signal ?? null
      return new Promise(() => {})
    })
    const probe = await renderProbe(HOST.id)
    await probe.run()

    expect(captured.signal?.aborted).toBe(false)
    await probe.unmount()

    expect(captured.signal?.aborted).toBe(true)
  })
})
